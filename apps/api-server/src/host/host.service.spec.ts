import { Test, TestingModule } from '@nestjs/testing';
import { HostService } from './host.service';
import { UserRepositoryService } from '@repository';
import { HostError, HostErrorCode } from '@error/index';
import { HostInfo, User } from '@type/index';
import { getHost, MAX_HOST_ALIAS_LENGTH, UNGROUPED_GROUP_ID } from './host-group.util';
import * as tokenActivity from '@cms-https-client/cms-token-activity';

describe('HostService', () => {
  let service: HostService;
  let user: User;

  const existingHost = {
    uid: 'host-a',
    address: '10.0.0.1',
    port: 8001,
    id: 'admin',
    alias: 'A',
    password: 'pw',
    initialLogin: false,
    dbProfiles: {},
  };

  beforeEach(async () => {
    user = {
      host_groups: {
        [UNGROUPED_GROUP_ID]: {
          name: '',
          defaultHostUid: 'host-a',
          hosts: { 'host-a': { ...existingHost } },
        },
      },
    } as unknown as User;

    const repository = {
      atomicUpdateUser: jest.fn(async (_userId: string, fn: (u: User) => Promise<User>) => fn(user)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HostService,
        { provide: UserRepositoryService, useValue: repository },
      ],
    }).compile();

    service = module.get<HostService>(HostService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  const newHost = (alias: string) => ({
    address: '10.0.0.2',
    port: 8001,
    id: 'admin',
    password: 'pw',
    alias,
  });

  async function expectAliasTooLong(promise: Promise<unknown>) {
    const err = await promise.then(
      () => undefined,
      (e) => e
    );
    expect(err).toBeInstanceOf(HostError);
    expect(err.code).toBe(HostErrorCode.INVALID_FORMAT);
    expect(err.additionalData).toEqual({ field: 'alias', reason: 'ALIAS_TOO_LONG', max: MAX_HOST_ALIAS_LENGTH });
  }

  describe('alias length cap', () => {
    it('addHost accepts an alias of exactly the max length', async () => {
      const alias = 'x'.repeat(MAX_HOST_ALIAS_LENGTH);
      const groups = await service.addHost('u1', newHost(alias));
      const aliases = Object.values(groups[UNGROUPED_GROUP_ID].hosts ?? {}).map((h) => h.alias);
      expect(aliases).toContain(alias);
    });

    it('addHost rejects an alias one character over the max', async () => {
      await expectAliasTooLong(service.addHost('u1', newHost('x'.repeat(MAX_HOST_ALIAS_LENGTH + 1))));
    });

    it('addHost measures the trimmed alias', async () => {
      const alias = 'x'.repeat(MAX_HOST_ALIAS_LENGTH);
      const groups = await service.addHost('u1', newHost(`  ${alias}\t`));
      const aliases = Object.values(groups[UNGROUPED_GROUP_ID].hosts ?? {}).map((h) => h.alias);
      expect(aliases).toContain(alias);
    });

    it('updateHost accepts an alias of exactly the max length', async () => {
      const alias = 'y'.repeat(MAX_HOST_ALIAS_LENGTH);
      const groups = await service.updateHost('u1', 'host-a', { alias });
      expect(groups[UNGROUPED_GROUP_ID].hosts?.['host-a'].alias).toBe(alias);
    });

    it('updateHost rejects an alias one character over the max and leaves the host unchanged', async () => {
      await expectAliasTooLong(
        service.updateHost('u1', 'host-a', { alias: 'y'.repeat(MAX_HOST_ALIAS_LENGTH + 1) })
      );
      expect(user.host_groups?.[UNGROUPED_GROUP_ID].hosts?.['host-a'].alias).toBe('A');
    });

    it('updateHost without an alias field keeps an existing alias untouched', async () => {
      const groups = await service.updateHost('u1', 'host-a', { port: 8002 });
      expect(groups[UNGROUPED_GROUP_ID].hosts?.['host-a'].alias).toBe('A');
    });
  });

  describe('group names', () => {
    async function refusal(promise: Promise<unknown>) {
      const err = await promise.then(
        () => undefined,
        (e) => e
      );
      expect(err).toBeInstanceOf(HostError);
      expect(err.code).toBe(HostErrorCode.INVALID_FORMAT);
      expect(err.toProblemDetails().status).toBe(400);
      return err;
    }

    beforeEach(() => {
      user.host_groups!['g-prod'] = { name: 'Production', hosts: {} };
      user.host_groups!['g-dev'] = { name: 'Dev', hosts: {} };
    });

    it('createHostGroup refuses another group\'s name, without case or outer spaces', async () => {
      const err = await refusal(service.createHostGroup('u1', '  production '));
      expect(err.additionalData).toEqual({
        field: 'name',
        reason: 'DUPLICATED_GROUP_NAME',
        groupName: 'production',
        message: 'A group named "production" already exists.',
      });
      expect(Object.keys(user.host_groups!)).toHaveLength(3);
    });

    it('createHostGroup refuses "Ungrouped" in any case', async () => {
      const err = await refusal(service.createHostGroup('u1', 'ungrouped'));
      expect(err.additionalData).toEqual({
        field: 'name',
        reason: 'RESERVED_GROUP_NAME',
        groupName: 'ungrouped',
        message: '"ungrouped" cannot be used as a group name — "Ungrouped" is reserved.',
      });
    });

    it('updateHostGroup refuses another group\'s name or "Ungrouped", and keeps the old name', async () => {
      const dup = await refusal(service.updateHostGroup('u1', 'g-dev', { name: 'PRODUCTION' }));
      expect(dup.additionalData).toMatchObject({ field: 'name', reason: 'DUPLICATED_GROUP_NAME', groupName: 'PRODUCTION' });
      const reserved = await refusal(service.updateHostGroup('u1', 'g-dev', { name: ' Ungrouped ' }));
      expect(reserved.additionalData).toMatchObject({ field: 'name', reason: 'RESERVED_GROUP_NAME', groupName: 'Ungrouped' });
      expect(user.host_groups!['g-dev'].name).toBe('Dev');
    });

    it('updateHostGroup lets a group keep its own name in another case', async () => {
      const groups = await service.updateHostGroup('u1', 'g-prod', { name: 'production' });
      expect(groups['g-prod'].name).toBe('production');
    });

    it('markGroupHa renames the group with the same checks: not another group\'s name, not Ungrouped', async () => {
      user.host_groups!['g-dev'].hosts = { 'host-b': { ...existingHost, uid: 'host-b', alias: 'B' } };
      const dup = await refusal(service.markGroupHa('u1', 'host-b', 'production'));
      expect(dup.additionalData).toMatchObject({ field: 'name', reason: 'DUPLICATED_GROUP_NAME', groupName: 'production' });
      expect(user.host_groups!['g-dev'].name).toBe('Dev');
      const ungrouped = await refusal(service.markGroupHa('u1', 'host-a', 'HA'));
      expect(ungrouped.additionalData).toMatchObject({ field: 'name', reason: 'CANNOT_RENAME_UNGROUPED' });
      expect(user.host_groups![UNGROUPED_GROUP_ID].name).toBe('');
    });

    it('markGroupHa keeps or takes a name no other group has', async () => {
      user.host_groups!['g-dev'].hosts = { 'host-b': { ...existingHost, uid: 'host-b', alias: 'B' } };
      expect((await service.markGroupHa('u1', 'host-b', ' Dev '))['g-dev'].name).toBe('Dev');
      expect((await service.markGroupHa('u1', 'host-b', 'HA cluster'))['g-dev'].name).toBe('HA cluster');
      expect((await service.markGroupHa('u1', 'host-a'))[UNGROUPED_GROUP_ID].name).toBe('');
    });

    it('createHostGroup still takes a new name', async () => {
      const groups = await service.createHostGroup('u1', 'Staging');
      expect(Object.values(groups).map((g) => g.name)).toContain('Staging');
    });
  });

  describe('updateHost and the stored CMS session', () => {
    const saved = () => getHost(user, 'host-a') as HostInfo;

    beforeEach(() => {
      Object.assign(saved(), { token: 'tok', cmsTokenIssuedAt: 123, cmsTokenActiveTimeSec: 600 });
    });

    it('keeps it when only the alias changes', async () => {
      await service.updateHost('u1', 'host-a', { alias: 'renamed' });

      expect(saved().cmsTokenIssuedAt).toBe(123);
      expect(saved().cmsTokenActiveTimeSec).toBe(600);
    });

    it('drops it when the server or CMS account changes', async () => {
      await service.updateHost('u1', 'host-a', { address: '10.0.0.2' });

      expect(saved().cmsTokenIssuedAt).toBeUndefined();
      expect(saved().cmsTokenActiveTimeSec).toBeUndefined();
    });

    it('forgets the old session when a login with the same settings brings a new token', async () => {
      const forget = jest.spyOn(tokenActivity, 'forgetCmsToken');
      try {
        await service.updateHost('u1', 'host-a', { alias: 'renamed', token: 'tok2' });

        expect(forget).toHaveBeenCalledWith('tok');
        expect(saved().token).toBe('tok2');
      } finally {
        forget.mockRestore();
      }
    });
  });
});
