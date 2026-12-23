import { expect, it } from 'vitest';
import { CM_KO } from './cmLabels.ko';

it('gives every line of the Korean create database guidance in Korean, with the volume size in the G unit', () => {
  for (const line of CM_KO.createDbGuidance) expect(line).toMatch(/[가-힣]/);
  expect(CM_KO.createDbGuidance.at(-1)).toContain('20 G');
});
