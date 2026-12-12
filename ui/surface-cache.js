/*
 * Surface cache: one stale-while-revalidate snapshot per screen and scope.
 *
 * Cross-tab invalidation contract (the only one; other screens adopt it):
 *   - Name: 'brainbase:surface-cache:invalidate'. It is both the BroadcastChannel
 *     name and the localStorage key used when BroadcastChannel is unavailable.
 *   - Message: { type, scopeKey }, where scopeKey comes from surfaceScopeKey().
 *     type 'scope-invalidated' drops cached data for the scope (organization
 *     switch, explicit invalidation). type 'session-invalidated' means the session
 *     for the scope ended (sign-out, HTTP 401/403); hosts that keep auth state can
 *     also react to it. A message without type is read as 'scope-invalidated'.
 *   - Every message for a matching scopeKey clears the cache, whatever its type.
 *     The message carries no credentials.
 * The older key 'brainbase:session-invalidated' (judgment history) moves to this
 * channel as type 'session-invalidated'.
 */
export const SURFACE_INVALIDATION_CHANNEL = 'brainbase:surface-cache:invalidate';
export const SURFACE_INVALIDATION_TYPES = Object.freeze(['scope-invalidated', 'session-invalidated']);
const INVALIDATION_CHANNEL = SURFACE_INVALIDATION_CHANNEL;

export function surfaceScopeKey({ orgId, personId, sessionEpoch }) {
    const parts = [orgId || 'personal', personId, sessionEpoch];
    if (parts.some((part) => part == null || !String(part).length || String(part).includes(':'))) {
        throw new TypeError('A surface scope requires non-empty, colon-free scope components');
    }
    return parts.join(':');
}

/**
 * One in-memory cache per surface and scope. Use a new cache when the scope changes.
 * Call invalidate() on the old scope before switching or signing out, and dispose()
 * when the instance is no longer needed. Only invalidation messages cross tabs.
 *
 * Each accept() takes a snapshot, including for streamed partial results. Supply
 * equal() only to compare complete snapshots. Treat snapshots as immutable.
 */
export function createSurfaceCache(scope, {
    equal = Object.is,
    window: host = globalThis.window,
} = {}) {
    const scopeKey = surfaceScopeKey(scope);
    const channel = host?.BroadcastChannel ? new host.BroadcastChannel(INVALIDATION_CHANNEL) : null;
    let snapshot = { state: 'empty', requestGen: 0, data: undefined, isComplete: false, error: null };
    let completeSnapshot;
    let attached;
    let active = false;
    let disposed = false;
    let scopeRevision = 0;
    const invalidationListeners = new Set();

    const read = () => ({ ...snapshot });

    function publish(update) {
        snapshot = { ...snapshot, ...update };
        attached?.(read());
    }

    function clear(type = 'scope-invalidated') {
        scopeRevision++;
        active = false;
        completeSnapshot = undefined;
        for (const listener of invalidationListeners) listener({ type });
        invalidationListeners.clear();
        publish({
            state: 'empty', requestGen: snapshot.requestGen + 1,
            data: undefined, isComplete: false, error: null,
        });
    }

    function receive(message) {
        if (message?.scopeKey !== scopeKey) return;
        clear(SURFACE_INVALIDATION_TYPES.includes(message.type) ? message.type : 'scope-invalidated');
    }

    function onMessage(event) {
        receive(event.data);
    }

    function onStorage(event) {
        if (event.key === INVALIDATION_CHANNEL && event.newValue) {
            let message;
            try {
                message = JSON.parse(event.newValue);
            } catch {
                return;
            }
            receive(message);
        }
    }

    function invalidate({ type = 'scope-invalidated' } = {}) {
        if (!SURFACE_INVALIDATION_TYPES.includes(type)) {
            throw new TypeError(`Unknown surface invalidation type: ${type}`);
        }
        if (disposed) return;
        clear(type);
        const message = { type, scopeKey };
        if (channel) {
            channel.postMessage(message);
            return;
        }
        try {
            // Remove the signal so a later invalidation can send the same value again.
            host?.localStorage.setItem(INVALIDATION_CHANNEL, JSON.stringify(message));
            host?.localStorage.removeItem(INVALIDATION_CHANNEL);
        } catch {
            // The local cache is already clear if browser storage is unavailable.
        }
    }

    channel?.addEventListener('message', onMessage);
    host?.addEventListener('storage', onStorage);

    return {
        scopeKey,
        get scopeRevision() { return scopeRevision; },
        read,
        onInvalidate(listener) {
            if (disposed) {
                listener();
                return () => {};
            }
            invalidationListeners.add(listener);
            return () => invalidationListeners.delete(listener);
        },
        attach(listener) {
            if (disposed) return;
            attached = listener;
            listener(read());
        },
        detach() {
            attached = undefined;
        },
        supersede() {
            if (disposed) return;
            active = false;
            publish({
                state: snapshot.state === 'stale_error' ? 'stale_error' : completeSnapshot ? 'ready' : 'empty',
                requestGen: snapshot.requestGen + 1,
                data: completeSnapshot?.data, isComplete: Boolean(completeSnapshot), error: snapshot.error,
            });
        },
        begin() {
            if (disposed) throw new Error('Surface cache is disposed');
            const requestGen = snapshot.requestGen + 1;
            active = true;
            publish({
                state: completeSnapshot ? 'revalidating' : 'loading_initial',
                requestGen, data: completeSnapshot?.data, isComplete: Boolean(completeSnapshot), error: null,
            });
            return requestGen;
        },
        accept(requestGen, { data, isComplete }) {
            if (!active || requestGen !== snapshot.requestGen) return false;
            if (isComplete === false) {
                publish({ state: 'partial_streaming', data, isComplete: false });
                return true;
            }
            const previous = completeSnapshot;
            completeSnapshot = { data: previous && equal(previous.data, data) ? previous.data : data };
            active = false;
            publish({ state: 'ready', data: completeSnapshot.data, isComplete: true });
            return true;
        },
        fail(requestGen, error) {
            if (!active || requestGen !== snapshot.requestGen) return false;
            if (error?.status === 401 || error?.status === 403) {
                invalidate({ type: 'session-invalidated' });
                return true;
            }
            active = false;
            publish({
                state: completeSnapshot ? 'stale_error' : 'error',
                data: completeSnapshot?.data, isComplete: Boolean(completeSnapshot), error,
            });
            return true;
        },
        invalidate,
        dispose() {
            disposed = true;
            attached = undefined;
            channel?.close();
            host?.removeEventListener('storage', onStorage);
            clear();
        },
    };
}
