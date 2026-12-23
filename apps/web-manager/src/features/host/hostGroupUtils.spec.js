import { describe, it, expect } from 'vitest';
import { inferHaNodeType, findImportGroupId, UNGROUPED_GROUP_ID } from './hostGroupUtils';

describe('inferHaNodeType', () => {
  it('reads the role from live haInfo', () => {
    expect(inferHaNodeType({ alias: 'anything' }, { isHA: true, currentNodeType: 'master' })).toBe('master');
  });

  it('never infers a role from the alias text, even one that looks tagged', () => {
    // This is the regression this function exists to prevent: a host whose
    // real, user-typed alias happens to contain "(master)" must not be
    // reported as HA just because of that text — HA role must come only
    // from live haInfo.
    expect(inferHaNodeType({ alias: 'cglee1_(master)' }, undefined)).toBeNull();
    expect(inferHaNodeType({ alias: 'cglee1_(master)' }, { isHA: false })).toBeNull();
  });

  it('returns null when haInfo has no usable role', () => {
    expect(inferHaNodeType({ alias: 'plain-host' }, { isHA: true, currentNodeType: 'unknown-role' })).toBeNull();
  });
});

describe('findImportGroupId', () => {
  const groups = {
    [UNGROUPED_GROUP_ID]: { name: 'Ungrouped', hosts: {} },
    'g-prod': { name: 'Production', hosts: {} },
  };

  it('finds a group already named so, without case or outer spaces', () => {
    expect(findImportGroupId(groups, ' production ')).toBe('g-prod');
    expect(findImportGroupId(groups, 'PRODUCTION')).toBe('g-prod');
  });

  it('is null for a new name', () => {
    expect(findImportGroupId(groups, 'Staging')).toBeNull();
    expect(findImportGroupId(undefined, 'Staging')).toBeNull();
  });

  it('takes the reserved "Ungrouped" to the no-group bucket, unless a group already has that name', () => {
    expect(findImportGroupId({}, 'ungrouped')).toBe(UNGROUPED_GROUP_ID);
    expect(findImportGroupId(groups, ' UNGROUPED')).toBe(UNGROUPED_GROUP_ID);
    expect(findImportGroupId({ ...groups, g1: { name: 'Ungrouped', hosts: {} } }, 'ungrouped')).toBe('g1');
  });

  it('takes the Korean name the bucket shows ("미분류") to the no-group bucket too, unless a group already has it', () => {
    expect(findImportGroupId(groups, ' 미분류 ')).toBe(UNGROUPED_GROUP_ID);
    expect(findImportGroupId({ ...groups, g2: { name: '미분류', hosts: {} } }, '미분류')).toBe('g2');
  });
});
