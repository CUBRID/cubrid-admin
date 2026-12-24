import { User } from '@type/index';
import {
  moveHostToGroup,
  findHostRef,
  isValidGroupNameStart,
  toSafeHost,
  findGroupNameConflict,
  createEmptyGroup,
  updateGroup,
  UNGROUPED_GROUP_ID,
} from './host-group.util';

function makeUser(groups: User['host_groups']): User {
  return { host_groups: groups } as User;
}

describe('moveHostToGroup', () => {
  const hostA = {
    uid: 'host-a',
    address: '10.0.0.1',
    port: 33000,
    id: 'dba',
    alias: 'A',
    password: 'pw',
    initialLogin: false,
    dbProfiles: {},
  };
  const hostB = {
    uid: 'host-b',
    address: '10.0.0.2',
    port: 33000,
    id: 'dba',
    alias: 'B',
    password: 'pw',
    initialLogin: false,
    dbProfiles: {},
  };

  it('returns false when host is not found', () => {
    const user = makeUser({});
    expect(moveHostToGroup(user, 'missing', 'group-2')).toBe(false);
  });

  it('returns false when target group does not exist', () => {
    const user = makeUser({
      'group-1': {
        name: 'G1',
        defaultHostUid: 'host-a',
        hosts: { 'host-a': hostA },
      },
    });
    expect(moveHostToGroup(user, 'host-a', 'group-missing')).toBe(false);
    expect(findHostRef(user, 'host-a')?.groupId).toBe('group-1');
  });

  it('is a no-op when host is already in the target group', () => {
    const user = makeUser({
      'group-1': {
        name: 'G1',
        defaultHostUid: 'host-a',
        hosts: { 'host-a': hostA },
      },
    });
    expect(moveHostToGroup(user, 'host-a', 'group-1')).toBe(true);
    expect(user.host_groups!['group-1'].hosts!['host-a']).toBe(hostA);
  });

  it('moves host to target group and reassigns default on source', () => {
    const user = makeUser({
      'group-1': {
        name: 'G1',
        defaultHostUid: 'host-a',
        hosts: { 'host-a': hostA, 'host-b': hostB },
      },
      'group-2': {
        name: 'G2',
        hosts: { },
      },
    });

    expect(moveHostToGroup(user, 'host-a', 'group-2')).toBe(true);
    expect(user.host_groups!['group-1'].defaultHostUid).toBe('host-b');
    expect(user.host_groups!['group-1'].hosts!['host-a']).toBeUndefined();
    expect(user.host_groups!['group-2'].hosts!['host-a']).toBe(hostA);
    expect(user.host_groups!['group-2'].defaultHostUid).toBe('host-a');
  });

  it('preserves source group when it becomes empty after move', () => {
    const user = makeUser({
      'group-1': {
        name: 'G1',
        defaultHostUid: 'host-a',
        hosts: { 'host-a': hostA },
      },
      'group-2': {
        name: 'G2',
        hosts: {},
      },
    });

    expect(moveHostToGroup(user, 'host-a', 'group-2')).toBe(true);
    // Empty groups are preserved — deletion is an explicit user action only.
    expect(user.host_groups!['group-1']).toBeDefined();
    expect(user.host_groups!['group-1'].hosts).toEqual({});
    expect(user.host_groups!['group-2'].hosts!['host-a']).toBe(hostA);
  });
});

describe('isValidGroupNameStart', () => {
  // Not a real ID-collision guard — a group's key is always a generated
  // uuid, and UNGROUPED_GROUP_ID is a fixed literal in that same key
  // namespace, never derived from `name` — so this is purely a readability
  // rule to keep group names from looking like an internal/reserved token.
  it('rejects names starting with an underscore', () => {
    expect(isValidGroupNameStart('__ungrouped__')).toBe(false);
    expect(isValidGroupNameStart('_prod')).toBe(false);
  });

  it('rejects names starting with other special characters', () => {
    expect(isValidGroupNameStart('-prod')).toBe(false);
    expect(isValidGroupNameStart('#prod')).toBe(false);
    expect(isValidGroupNameStart(' prod')).toBe(false);
  });

  it('accepts names starting with a letter or digit, including non-ASCII letters', () => {
    expect(isValidGroupNameStart('Production')).toBe(true);
    expect(isValidGroupNameStart('1st-floor')).toBe(true);
    expect(isValidGroupNameStart('운영 클러스터')).toBe(true);
  });
});

describe('group name conflicts', () => {
  const groups = () =>
    makeUser({
      [UNGROUPED_GROUP_ID]: { name: 'Ungrouped', hosts: {} },
      'g-prod': { name: 'Production', hosts: {} },
      'g-dev': { name: 'Dev', hosts: {} },
    });

  it('finds the reserved name and other groups\' names without case or outer spaces', () => {
    const user = groups();
    expect(findGroupNameConflict(user, 'Ungrouped')).toBe('RESERVED_GROUP_NAME');
    expect(findGroupNameConflict(user, '  ungROUPED ')).toBe('RESERVED_GROUP_NAME');
    // The name the Korean screen shows for the bucket.
    expect(findGroupNameConflict(user, ' 미분류 ')).toBe('RESERVED_GROUP_NAME');
    expect(findGroupNameConflict(user, 'production')).toBe('DUPLICATED_GROUP_NAME');
    expect(findGroupNameConflict(user, ' DEV\t')).toBe('DUPLICATED_GROUP_NAME');
    expect(findGroupNameConflict(user, 'Staging')).toBeNull();
    expect(findGroupNameConflict(user, 'Prod uction')).toBeNull();
  });

  it('reserves "Ungrouped" before the bucket exists', () => {
    expect(findGroupNameConflict(makeUser({}), 'ungrouped')).toBe('RESERVED_GROUP_NAME');
  });

  it('lets the renamed group keep its own name', () => {
    expect(findGroupNameConflict(groups(), 'PRODUCTION', 'g-prod')).toBeNull();
    expect(findGroupNameConflict(groups(), 'dev', 'g-prod')).toBe('DUPLICATED_GROUP_NAME');
  });

  it('createEmptyGroup refuses a taken or reserved name and adds nothing', () => {
    const user = groups();
    expect(() => createEmptyGroup(user, ' production ')).toThrow('DUPLICATED_GROUP_NAME');
    expect(() => createEmptyGroup(user, 'UNGROUPED')).toThrow('RESERVED_GROUP_NAME');
    expect(Object.keys(user.host_groups!)).toHaveLength(3);
    const id = createEmptyGroup(user, 'Staging');
    expect(user.host_groups![id].name).toBe('Staging');
  });

  it('updateGroup refuses a taken or reserved name, and allows a case change of its own name', () => {
    const user = groups();
    expect(() => updateGroup(user, 'g-dev', { name: 'production' })).toThrow('DUPLICATED_GROUP_NAME');
    expect(() => updateGroup(user, 'g-dev', { name: ' Ungrouped' })).toThrow('RESERVED_GROUP_NAME');
    expect(user.host_groups!['g-dev'].name).toBe('Dev');
    expect(updateGroup(user, 'g-dev', { name: 'DEV' })).toBe(true);
    expect(user.host_groups!['g-dev'].name).toBe('DEV');
  });
});

describe('toSafeHost', () => {
  const host = { uid: 'h1', alias: 'a', address: '10.0.0.1', port: 8001, id: 'admin' };

  it('says whether a password is saved without sending it', () => {
    const withPassword = toSafeHost({ ...host, password: 'secret', token: 't' } as never);
    expect(withPassword).toMatchObject({ uid: 'h1', hasPassword: true });
    expect(withPassword).not.toHaveProperty('password');
    expect(withPassword).not.toHaveProperty('token');
    // A host imported from a file comes in without one.
    expect(toSafeHost({ ...host, password: '' } as never).hasPassword).toBe(false);
    expect(toSafeHost({ ...host } as never).hasPassword).toBe(false);
  });
});
