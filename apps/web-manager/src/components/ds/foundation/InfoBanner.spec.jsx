import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { InfoBanner } from './InfoBanner';

const contentClass = (node) => {
  const box = document.createElement('div');
  box.innerHTML = renderToStaticMarkup(node);
  return box.firstChild.lastChild.className;
};

it('is as wide as its text by default, and takes the whole width with fill', () => {
  expect(contentClass(<InfoBanner title="t">x</InfoBanner>)).toBe('space-y-1');
  expect(contentClass(<InfoBanner title="t" fill>x</InfoBanner>).split(' ')).toEqual(expect.arrayContaining(['min-w-0', 'flex-1', 'space-y-1']));
});
