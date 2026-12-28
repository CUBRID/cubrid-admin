import { Test, TestingModule } from '@nestjs/testing';
import { CmsConfigController } from './cms-config.controller';
import { CmsConfigService } from './cms-config.service';
import { ValidationError } from '@error/validation/validation-error';
import { ValidationErrorCode } from '@error/validation/validation-error-code';

describe('CmsConfigController', () => {
  let controller: CmsConfigController;
  let cmsConfigService: jest.Mocked<CmsConfigService>;

  beforeEach(async () => {
    const mockCmsConfigService = {
      getAddBrokerInfo: jest.fn(),
      getEnv: jest.fn(),
      getParamDump: jest.fn(),
      getPlanDump: jest.fn(),
      getStatDump: jest.fn(),
      startStatDumpWatcher: jest.fn(),
      stopStatDumpWatcher: jest.fn(),
      getAllSystemParam: jest.fn(),
      setSystemParam: jest.fn(),
      setSystemParamFromRawEdit: jest.fn(),
      setBrokerParam: jest.fn(),
      setBrokerParamFromRawEdit: jest.fn(),
    };
    cmsConfigService = mockCmsConfigService as unknown as jest.Mocked<CmsConfigService>;

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CmsConfigController],
      providers: [
        { provide: CmsConfigService, useValue: mockCmsConfigService },
      ],
    }).compile();

    controller = module.get<CmsConfigController>(CmsConfigController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('getAddBrokerInfo', () => {
    it('should call cmsConfigService.getAddBrokerInfo and return broker config', async () => {
      const mockResponse = {
        conflist: [{ confdata: ['[broker]', 'SERVICE = ON'] }],
        confname: 'broker',
      };
      cmsConfigService.getAddBrokerInfo.mockResolvedValue(mockResponse);

      const req = { user: { sub: 'user-123' } };
      const result = await controller.getAddBrokerInfo(
        req as any,
        'host-uid-1',
        'brokerconf'
      );

      expect(cmsConfigService.getAddBrokerInfo).toHaveBeenCalledWith(
        'user-123',
        'host-uid-1',
        'brokerconf'
      );
      expect(result).toEqual(mockResponse);
    });
  });

  describe('setBrokerParam', () => {
    it('should call cmsConfigService.setBrokerParamFromRawEdit and return { success: true }', async () => {
      cmsConfigService.setBrokerParamFromRawEdit.mockResolvedValue({ success: true });

      const req = { user: { sub: 'user-123' } };
      const body = { confdata: ['[broker]', 'SERVICE=ON'], loaded: ['[broker]'] };
      const result = await controller.setBrokerParam(req as any, 'host-uid-1', body);

      expect(cmsConfigService.setBrokerParamFromRawEdit).toHaveBeenCalledWith(
        'user-123',
        'host-uid-1',
        body.confdata,
        body.loaded
      );
      expect(result).toEqual({ success: true });
    });
  });

  describe('statdump watcher', () => {
    it('start delegates with the user, host and dbname', async () => {
      cmsConfigService.startStatDumpWatcher.mockResolvedValue({ running: true, alreadyRunning: false });
      await expect(controller.startStatDumpWatcher({ user: { sub: 'u1' } }, 'h1', 'demodb')).resolves.toEqual({ running: true, alreadyRunning: false });
      expect(cmsConfigService.startStatDumpWatcher).toHaveBeenCalledWith('u1', 'h1', 'demodb');
    });

    it('stop delegates with the user, host and dbname', async () => {
      cmsConfigService.stopStatDumpWatcher.mockResolvedValue({ running: false, wasRunning: true });
      await expect(controller.stopStatDumpWatcher({ user: { sub: 'u1' } }, 'h1', 'demodb')).resolves.toEqual({ running: false, wasRunning: true });
      expect(cmsConfigService.stopStatDumpWatcher).toHaveBeenCalledWith('u1', 'h1', 'demodb');
    });
  });
  describe('getAllSystemParam', () => {
    const req = { user: { sub: 'user-123' } };
    const refusal = (confname?: unknown) =>
      controller.getAllSystemParam(req as any, 'host-uid-1', confname as string).then(
        () => undefined,
        (e) => e
      );

    it('reads each confname CMS knows by name', async () => {
      cmsConfigService.getAllSystemParam.mockResolvedValue({ conflist: [] } as any);
      for (const confname of ['cubridconf', 'cmconf', 'haconf', 'databases']) {
        await controller.getAllSystemParam(req as any, 'host-uid-1', confname);
        expect(cmsConfigService.getAllSystemParam).toHaveBeenLastCalledWith('user-123', 'host-uid-1', confname);
      }
    });

    it('refuses a missing confname as a missing field, without asking CMS', async () => {
      for (const confname of [undefined, '']) {
        const err = await refusal(confname);
        expect(err).toBeInstanceOf(ValidationError);
        expect(err.code).toBe(ValidationErrorCode.MISSING_REQUIRED_FIELD);
        expect(err.toProblemDetails().status).toBe(400);
        expect(err.additionalData.missingFields).toEqual(['confname']);
      }
      expect(cmsConfigService.getAllSystemParam).not.toHaveBeenCalled();
    });

    it('refuses any other confname, without asking CMS', async () => {
      for (const confname of ['cubrid_broker.conf', 'cubrid.conf', '../x', 'CUBRIDCONF', ['cubridconf', 'cmconf']]) {
        const err = await refusal(confname);
        expect(err).toBeInstanceOf(ValidationError);
        expect(err.code).toBe(ValidationErrorCode.INVALID_FIELD_FORMAT);
        expect(err.toProblemDetails().status).toBe(400);
        expect(err.additionalData).toMatchObject({ fieldName: 'confname', confname, reason: 'CONFNAME_NOT_READABLE' });
      }
      expect(cmsConfigService.getAllSystemParam).not.toHaveBeenCalled();
    });
  });

  describe('paramdump', () => {
    it('passes both=y through as a request for client parameters', async () => {
      cmsConfigService.getParamDump.mockResolvedValue({ dbname: 'demodb', server: [] });
      const req = { user: { sub: 'user-123' } };

      await controller.paramdump(req as any, 'host-uid-1', 'demodb', 'y');
      expect(cmsConfigService.getParamDump).toHaveBeenCalledWith('user-123', 'host-uid-1', 'demodb', true);

      await controller.paramdump(req as any, 'host-uid-1', 'demodb');
      expect(cmsConfigService.getParamDump).toHaveBeenLastCalledWith('user-123', 'host-uid-1', 'demodb', false);
    });
  });
});
