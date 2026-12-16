import { describe, expect, it } from 'vitest';
import { THREE } from '../../ui/world/world-vendor.js';
import {
  drawFacade, gableRoof, hashUnit, muted, paintVertices, roundedPlate, valueNoise,
} from '../../ui/world/world-scenery.js';

describe('repeatable scenery', () => {
  it.each([['', 0.6261], ['sea', 0.742], ['雪', 0.8269]])('keeps the hash of "%s" in [0, 1)', (key, expected) => {
    const value = hashUnit(key);
    expect(value).toBe(expected);
    expect(hashUnit(key)).toBe(value);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThan(1);
  });

  it('matches the seeded lattice at integer coordinates', () => {
    expect(valueNoise(0, 0)).toBe(hashUnit('n0,0'));
    expect(valueNoise(-3, 2, 'sea')).toBe(hashUnit('sea-3,2'));
    expect(valueNoise(4, -1, 'hill')).toBe(hashUnit('hill4,-1'));
  });

  it('repeats bounded interpolation on both sides of zero', () => {
    for (const [x, z] of [[-1.25, 2.5], [-0.001, -0.5], [0.001, 0.75], [3.5, 9.25]]) {
      const value = valueNoise(x, z, 'sea');
      expect(valueNoise(x, z, 'sea')).toBe(value);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    expect(valueNoise(-1.25, 2.5, 'sea')).toBeCloseTo(0.74454375, 8);
  });

  it('stores one RGB triple per vertex in position order', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 1, 1, -1, 0], 3));
    paintVertices(geometry, (color, x, y, z) => color.setRGB((x + 1) / 2, (y + 1) / 2, (z + 1) / 2));
    const { position, color } = geometry.attributes;
    expect(position.count).toBe(2);
    expect(color.count).toBe(position.count);
    expect(color.itemSize).toBe(3);
    expect([...color.array]).toEqual([0, 0.5, 1, 1, 0, 0.5]);
  });

  it('creates nonempty plate and roof meshes with finite coordinates', () => {
    for (const geometry of [roundedPlate(6, 4, 1, 0.5), gableRoof(4, 3, 2)]) {
      const { position } = geometry.attributes;
      expect(position.count).toBeGreaterThan(0);
      expect(position.array.every(Number.isFinite)).toBe(true);
    }
  });

  it('mutes from the original colour to the scenery tint', () => {
    expect(muted(0x123456, 0).getHex()).toBe(0x123456);
    expect(muted(0x123456, 1).getHex()).toBe(0xb9c2bb);
  });
});

function render(style, size, lit, glowOnly) {
  const fills = [];
  const ctx = {
    fillRect(...rect) { fills.push({ rect, fill: this.fillStyle }); },
    createLinearGradient() { return { addColorStop() {} }; },
    beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
  };
  drawFacade(ctx, size, size, style, 0x123456, lit, glowOnly);
  return fills;
}

// Pane indices follow drawing order. Neither research window lights up for this tile.
describe.each([
  ['glass', 256, 16, [4, 5, 56, 49], [1, 2, 3, 5, 6, 9, 10, 13, 14]],
  ['office', 256, 16, [4, 34, 26, 74], [1, 2, 3, 6, 9, 12, 13, 15]],
  ['brick', 128, 2, [18, 26, 34, 74], [0]],
  ['civic', 128, 1, [30, 14, 68, 96], [0]],
  ['research', 128, 2, [20, 18, 28, 90], []],
  ['house', 128, 2, [22, 40, 32, 42], [0]],
])('%s facade', (style, size, count, firstPane, litIndices) => {
  it.each([true, false])('aligns the glow mask with the painted panes when lit=%s', (lit) => {
    const [wall, ...details] = render(style, size, lit, false);
    const panes = details.filter(({ fill }) => typeof fill === 'object' || fill === '#ffd98c');
    expect(wall).toEqual({ rect: [0, 0, size, size], fill: '#123456' });
    expect(panes).toHaveLength(count);
    expect(panes[0].rect).toEqual(firstPane);

    const expectedMask = panes.map(({ rect, fill }, index) => {
      const on = lit && litIndices.includes(index);
      if (on) expect(fill).toBe('#ffd98c');
      else expect(fill.addColorStop).toBeTypeOf('function');
      return { rect, fill: on ? '#ffffff' : '#000000' };
    });
    expect(render(style, size, lit, true)).toEqual([
      { rect: wall.rect, fill: '#000000' },
      ...expectedMask,
    ]);
  });
});
