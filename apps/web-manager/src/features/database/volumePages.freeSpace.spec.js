import { expect, it } from 'vitest';
import { freeSpaceText } from './volumePages';

it('shows the disk free space CMS gives in M with a unit that fits', () => {
  expect(freeSpaceText('1468006')).toBe('1.4 T');
  expect(freeSpaceText(2048)).toBe('2 G');
  expect(freeSpaceText('512')).toBe('512 M');
  expect(freeSpaceText('')).toBe('—');
  expect(freeSpaceText(undefined)).toBe('—');
  expect(freeSpaceText('n/a')).toBe('—');
});
