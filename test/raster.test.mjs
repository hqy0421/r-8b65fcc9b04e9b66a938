import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../drawing/geometry.js';
import { TileCache } from '../raster/cache.js';
import { coverOrder, coveringTiles, rasterLevel } from '../raster/grid.js';
import { RasterQueue } from '../raster/queue.js';
import { compareSamples } from '../observe/trial.js';

test('tile boundaries are exclusive at the viewport bottom and right', () => {
  const paper = box(0, 0, 512, 512);
  const task = coveringTiles(box(-40, -10, 296, 266), paper, 0.5, 4);
  assert.deepEqual(task.map(item => item.key), ['4/0.5/0/0']);
  assert.equal(task[0].bytes, 128 * 128 * 4);
  assert.equal(rasterLevel(0.45, 2), 1);
});

test('cache evicts the least recently used surfaces and frees them once', () => {
  const released = [];
  const cache = new TileCache(12);
  const task = key => ({ key, bytes: 6 });
  for (const key of ['a', 'b']) {
    cache.retain(task(key), { release: () => released.push(key) });
  }
  assert.equal(cache.lookup('a').key, 'a');
  cache.retain(task('c'), { release: () => released.push('c') });
  assert.deepEqual(released, ['b']);
  assert.equal(cache.report().peak, 12);
  cache.resizeBudget(6);
  assert.deepEqual(released, ['b', 'a']);
  cache.clear();
  assert.equal(cache.bytes, 0);
  assert.deepEqual(released, ['b', 'a', 'c']);
});

test('new viewport requests preserve distinct tile coordinates and mark origin', () => {
  const cache = new TileCache(8);
  const queue = new RasterQueue();
  queue.reconcile([{ key: 'old' }, { key: 'shared' }], cache);
  queue.reconcile([{ key: 'shared' }, { key: 'new' }], cache);
  const work = queue.take(20);
  assert.deepEqual(work.map(item => [item.task.key, item.current]).sort(), [
    ['new', true], ['shared', true]
  ]);
});

test('leaving tiles are dropped from the pending queue and released from the cache', () => {
  const released = [];
  const cache = new TileCache(1_000_000);
  const task = key => ({ key, bytes: 6 });
  cache.retain(task('west'), { release: () => released.push('west') });
  cache.retain(task('shared'), { release: () => released.push('shared') });
  const queue = new RasterQueue();
  queue.reconcile([task('west'), task('shared')], cache);
  queue.take(1);
  queue.reconcile([task('shared'), task('east')], cache);
  assert.equal(queue.size, 1);
  assert.equal(queue.pending.has('east'), true);
  assert.equal(queue.pending.has('shared'), false);
  assert.equal(queue.pending.has('west'), false);

  cache.retainView(new Set(['shared', 'east']));
  assert.deepEqual(released, ['west']);
  assert.equal(cache.has('shared'), true);
  assert.equal(cache.peek('west'), null);
});

test('coverage is ordered from the viewport center outward', () => {
  const tasks = coveringTiles(box(0, 0, 1024, 1024), box(0, 0, 2048, 2048), 1, 1);
  const ordered = coverOrder(tasks, { x: 1000, y: 1000 });
  assert.equal(ordered.length, 16);
  assert.deepEqual([ordered[0].col, ordered[0].row], [3, 3]);
  assert.deepEqual([ordered.at(-1).col, ordered.at(-1).row], [0, 0]);
  assert.ok(ordered[0].bounds.x + ordered[0].bounds.width / 2 > 512);
});

test('switching from a west station to an east station only schedules the new view', () => {
  const paper = box(0, 0, 6656, 4096);
  const west = coveringTiles(box(576, 544, 544, 544), paper, 1, 1);
  const east = coveringTiles(box(5312, 2944, 576, 576), paper, 1, 1);
  assert.equal(west.some(task => east.some(other => other.key === task.key)), false);

  const cache = new TileCache(48 * 1024 * 1024);
  const queue = new RasterQueue();
  queue.reconcile(coverOrder(west, { x: 848, y: 816 }), cache);
  queue.take(2);
  queue.reconcile(coverOrder(east, { x: 5600, y: 3220 }), cache);

  const scheduled = [...queue.pending.values()].map(task => task.key);
  assert.equal(scheduled.length, east.length);
  assert.ok(scheduled.every(key => east.some(task => task.key === key)));
  assert.ok(coverOrder(east, { x: 5600, y: 3220 })[0].key === queue.take(1)[0].task.key);
});

test('trials reject distinct drawings and repeated frame references', () => {
  assert.equal(compareSamples(null, null).status, 'waiting');
  assert.equal(compareSamples({ drawing: 'a', frame: 4 }, { drawing: 'b', frame: 4 }).notes.length, 2);
});
