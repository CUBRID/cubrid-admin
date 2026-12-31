import { expect, it } from 'vitest';
import reducer, { closeHaAddNodes, haRunChanged, minimizeHaAddNodes, openHaAddNodes } from './haAddNodesSlice';

const start = reducer(undefined, { type: '@@init' });

it('opens a new wizard per opening, and closes it', () => {
  const a = reducer(start, openHaAddNodes('h1'));
  expect(a.session).toEqual({ hostUid: 'h1', seq: 1 });
  const b = reducer(reducer(a, closeHaAddNodes()), openHaAddNodes('h1'));
  expect(b.session).toEqual({ hostUid: 'h1', seq: 2 });
});

it('keeps the window of a run open, and opens it again rather than another host', () => {
  let s = reducer(start, openHaAddNodes('h1'));
  s = reducer(s, haRunChanged({ hostUid: 'h1', uuid: 'r1' }));
  expect(s.running).toEqual({ hostUid: 'h1', uuid: 'r1' });
  s = reducer(s, closeHaAddNodes());
  expect(s.session).toEqual({ hostUid: 'h1', seq: 1 });
  s = reducer(s, openHaAddNodes('h2'));
  expect(s.session).toEqual({ hostUid: 'h1', seq: 1 });
  s = reducer(s, haRunChanged(null));
  expect(s.running).toBeNull();
  s = reducer(s, closeHaAddNodes());
  expect(s.session).toBeNull();
});

it('puts only a running window aside, and shows it again when opened or when the run ends', () => {
  let s = reducer(reducer(start, openHaAddNodes('h1')), minimizeHaAddNodes());
  expect(s.minimized).toBe(false);
  s = reducer(s, haRunChanged({ hostUid: 'h1', uuid: 'r1' }));
  s = reducer(s, minimizeHaAddNodes());
  expect(s.minimized).toBe(true);
  expect(reducer(s, openHaAddNodes('h2'))).toMatchObject({ minimized: false, session: { hostUid: 'h1', seq: 1 } });
  expect(reducer(s, haRunChanged(null)).minimized).toBe(false);
});

it('drops the window and the run of a host that disconnects, and only of that host', () => {
  let s = reducer(reducer(start, openHaAddNodes('h1')), haRunChanged({ hostUid: 'h1', uuid: 'r1' }));
  s = reducer(s, minimizeHaAddNodes());
  expect(reducer(s, { type: 'host/revokeHostLogin', payload: 'h2' })).toBe(s);
  expect(reducer(s, { type: 'host/revokeHostLogin', payload: 'h1' })).toMatchObject({ session: null, running: null, minimized: false, seq: 1 });
});
