/*
 * Optimistic action: one write intent with an optional display-only overlay.
 * Pair it with ui/surface-cache.js; HTTP 401/403 sends 'session-invalidated'
 * on the shared invalidation channel described there.
 */
const actionsByCache = new WeakMap();

/**
 * Create one action per intent. submit() and lookup() receive the same headers.
 * submit returns a response with an HTTP status. lookup is a read-only operation
 * that returns { outcome: 'confirmed' | 'rejected' | 'unknown' }; only definitive
 * server evidence should produce a terminal outcome. Transport failures, including
 * timeouts, must reject. An inconclusive result can be looked up again.
 *
 * With a scoped cache, provide the record key and the numeric canonical version
 * captured at submission. lookup receives requestGen and returns canonical surface
 * data plus the record version for a confirmation or conflict refresh.
 * A competing action for the same record remains idle until the active one settles.
 *
 * The overlay is display-only. The caller reads back canonical state separately.
 * confirmed_only is the default; opt into optimistic mode for reversible actions.
 */
export function createOptimisticAction({
    mode = 'confirmed_only',
    irreversible = false,
    overlay,
    cache,
    recordKey,
    version,
    submit,
    lookup,
    idempotencyKey = globalThis.crypto.randomUUID(),
}) {
    if (mode !== 'confirmed_only' && mode !== 'optimistic') {
        throw new TypeError('Invalid action mode');
    }
    if (cache && (recordKey == null || !Number.isSafeInteger(version))) {
        throw new TypeError('Scoped actions require a record key and canonical version');
    }
    if (cache && !actionsByCache.has(cache)) actionsByCache.set(cache, new Map());
    const activeActions = cache && actionsByCache.get(cache);
    const scopeRevision = cache?.scopeRevision;
    const controller = new AbortController();
    const actionMode = irreversible ? 'confirmed_only' : mode;
    const request = Object.freeze({
        headers: Object.freeze({ 'Idempotency-Key': idempotencyKey }),
        signal: controller.signal,
    });
    const optimisticOverlay = actionMode === 'optimistic' ? structuredClone(overlay) : undefined;
    let state = 'idle';
    let response;
    let pendingOverlay;
    let inFlight;
    let unsubscribe;
    let canceled = false;

    function release() {
        pendingOverlay = undefined;
        unsubscribe?.();
        if (activeActions?.get(recordKey) === cancel) activeActions.delete(recordKey);
    }

    function cancel() {
        canceled = true;
        state = 'canceled';
        response = undefined;
        release();
        controller.abort();
    }

    function read() {
        return { state, mode: actionMode, idempotencyKey, pendingOverlay: structuredClone(pendingOverlay), response };
    }

    async function readBack({ conflict = false, retry = false } = {}) {
        const requestGen = cache?.begin();
        let result;
        try {
            result = await lookup({ ...request, requestGen, retry });
        } catch (error) {
            // A canceled action has ended: a late failure, even 401/403, changes nothing.
            if (canceled) return 'canceled';
            // Check the session end before fail(): a newer request makes fail() ignore it.
            if (error?.status === 401 || error?.status === 403) {
                cache?.invalidate({ type: 'session-invalidated' });
                return 'rolled_back';
            }
            cache?.fail(requestGen, error);
            return 'reconciling_unknown';
        }
        if (canceled) return 'canceled';
        if (result?.status === 401 || result?.status === 403) {
            cache?.invalidate({ type: 'session-invalidated' });
            return 'rolled_back';
        }
        if (!conflict && result?.outcome === 'rejected') {
            cache?.fail(requestGen, result);
            return 'rolled_back';
        }
        if (!cache) return result?.outcome === 'confirmed' ? 'confirmed' : 'reconciling_unknown';
        if ((conflict || result?.outcome === 'confirmed')
            && Number.isSafeInteger(result?.version) && result.version >= version + Number(!conflict)
            && Object.hasOwn(result, 'data')
            && cache.accept(requestGen, { data: result.data, isComplete: true })) {
            return 'confirmed';
        }
        cache.fail(requestGen, result);
        return 'reconciling_unknown';
    }

    function perform(operation) {
        inFlight = Promise.resolve()
            .then(() => canceled ? 'canceled' : operation())
            .then((outcome) => {
                if (!canceled) state = outcome;
            })
            .catch(() => {
                if (!canceled) {
                    response = undefined;
                    state = 'reconciling_unknown';
                }
            })
            .then(() => {
                if (state !== 'reconciling_unknown') release();
                inFlight = undefined;
                return read();
            });
        return inFlight;
    }

    return {
        read,
        cancel,
        run() {
            if (inFlight) return inFlight;
            if (state !== 'idle' || activeActions?.has(recordKey)) return Promise.resolve(read());
            if (cache?.scopeRevision !== scopeRevision) {
                cancel();
                return Promise.resolve(read());
            }
            state = 'pending';
            pendingOverlay = optimisticOverlay;
            activeActions?.set(recordKey, cancel);
            unsubscribe = cache?.onInvalidate(cancel);
            if (!canceled) cache?.supersede();
            return perform(async () => {
                const result = await submit(request);
                if (canceled) return 'canceled';
                response = result;
                const { status } = result;
                if (status === 401 || status === 403) cache?.invalidate({ type: 'session-invalidated' });
                if (status === 409 && cache) {
                    pendingOverlay = undefined;
                    await readBack({ conflict: true });
                    return 'rolled_back';
                }
                if (status >= 400 && status < 500 && status !== 408) return 'rolled_back';
                if (status >= 200 && status < 300 && status !== 202) {
                    return cache ? readBack() : 'confirmed';
                }
                return 'reconciling_unknown';
            });
        },
        reconcile({ retry = false } = {}) {
            if (inFlight) return inFlight;
            if (state !== 'reconciling_unknown') return Promise.resolve(read());
            return perform(() => readBack({ retry }));
        },
    };
}
