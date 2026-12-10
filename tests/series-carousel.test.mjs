import test from 'node:test';
import assert from 'node:assert/strict';
import { seriesCarouselFrame as frame } from '../shared/series-carousel.mjs';
test('zero to three BP entries stay static with no timer', () => {
  for (const count of [0,1,2,3,-1,NaN]) for (const time of [0,3000,10000,999999]) assert.deepEqual(frame(count,time),{index:0,position:0,direction:1,moving:false,nextInMs:null});
});
test('five entries travel continuously in both directions and pause only at endpoints', () => {
  for (const time of [0,9999]) { const state=frame(5,time);assert.equal(state.position,0);assert.equal(state.moving,false); }
  for (const [time,position] of [[10000,0],[10750,.25],[11500,.5],[13000,1],[15250,1.75]]) { const state=frame(5,time);assert.equal(state.position,position);assert.equal(state.moving,true);assert.equal(state.direction,1); }
  for (const time of [16000,25999]) { const state=frame(5,time);assert.equal(state.position,2);assert.equal(state.moving,false); }
  for (const [time,position] of [[26000,2],[26750,1.75],[27500,1.5],[29000,1],[31250,.25]]) { const state=frame(5,time);assert.equal(state.position,position);assert.equal(state.moving,true);assert.equal(state.direction,-1); }
  assert.deepEqual(frame(5,32000),{index:0,position:0,direction:1,moving:false,nextInMs:10000});
});
test('four entries retain continuous travel and ten-second holds at both edges', () => {
  assert.equal(frame(4,11500).position,.5);assert.equal(frame(4,13000).position,1);assert.equal(frame(4,22999).moving,false);assert.equal(frame(4,24500).position,.5);assert.equal(frame(4,26000).position,0);
});
test('long-running or resumed clocks produce bounded progress and a positive next delay', () => {
  for(const count of [4,5,6,9])for(const time of [-1,NaN,0,13000,1e9,864000000]){const state=frame(count,time);assert.ok(state.position>=0&&state.position<=count-3);assert.ok(state.nextInMs>0&&state.nextInMs<=10000);}
});
