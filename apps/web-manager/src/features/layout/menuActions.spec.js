import { describe, expect, it, vi } from 'vitest';
// The real slices pull in apiClient/localStorage at import time; the map only
// needs their action creators, so fake them with the same action types.
vi.mock('./layoutSlice', () => ({
  openTab: (payload) => ({ type: 'layout/openTab', payload }),
  showStatusModal: (payload) => ({ type: 'layout/showStatusModal', payload }),
  askWorkspaceSwitch: (payload) => ({ type: 'layout/askWorkspaceSwitch', payload }),
  openWorkspaceExport: () => ({ type: 'layout/openWorkspaceExport' }),
}));
vi.mock('./appBarSlice', () => ({
  setAboutCubrid: (payload) => ({ type: 'appBar/setAboutCubrid', payload }),
  openUpdateCheck: (payload) => ({ type: 'appBar/openUpdateCheck', payload }),
}));
vi.mock('../host/hostSlice', () => Object.fromEntries(
  ['openAddHostModal', 'openEditHostModal', 'openServerVersionModal', 'openImportExportModal', 'openCmsUserManagementModal']
    .map((name) => [name, (payload) => ({ type: `host/${name}`, payload })])
));

import {
  ALL_MENU_ACTIONS_DISABLED,
  NO_DASHBOARD_MENU_ACTIONS,
  MENU_ACTIONS,
  getMenuActionEnabled,
  runMenuAction,
} from './menuActions';

const CM = { noHostSelected: 'No host selected', selectHostHint: 'Select a host' };
const run = (id, selectedHostUid = 'h1') => {
  const dispatch = vi.fn();
  const handled = runMenuAction(id, { dispatch, CM, selectedHostUid });
  return { handled, actions: dispatch.mock.calls.map(([action]) => action) };
};

describe('getMenuActionEnabled', () => {
  it('gates host-bound actions on the selected and authorized host', () => {
    const none = getMenuActionEnabled({ selectedHostUid: null, authorizedHosts: [] });
    expect(none[MENU_ACTIONS.addHost]).toBe(true);
    expect(none[MENU_ACTIONS.editHost]).toBe(false);
    expect(none[MENU_ACTIONS.serverVersion]).toBe(false);
    expect(none[MENU_ACTIONS.cmsAccountManagement]).toBe(false);
    expect(none[MENU_ACTIONS.editCubridConfig]).toBe(true);

    const unauthorized = getMenuActionEnabled({ selectedHostUid: 'h1', authorizedHosts: [] });
    expect(unauthorized[MENU_ACTIONS.editHost]).toBe(true);
    expect(unauthorized[MENU_ACTIONS.cmsAccountManagement]).toBe(false);

    const authorized = getMenuActionEnabled({ selectedHostUid: 'h1', authorizedHosts: ['h1'], hosts: [{ uid: 'h1', id: 'admin' }] });
    expect(authorized[MENU_ACTIONS.cmsAccountManagement]).toBe(true);
    expect(authorized[MENU_ACTIONS.checkForUpdates]).toBe(true);
  });

  it('offers CMS Account Management only on a host connected with the CMS admin account, as CA does', () => {
    const enabledFor = (id) => getMenuActionEnabled({
      selectedHostUid: 'h1', authorizedHosts: ['h1'], hosts: [{ uid: 'h1', id }],
    })[MENU_ACTIONS.cmsAccountManagement];
    expect(enabledFor('admin')).toBe(true);
    expect(enabledFor('monitor_user')).toBe(false);
    // CA compares the name exactly (userName.equals("admin")).
    expect(enabledFor('Admin')).toBe(false);
  });

  it('covers every action id, as does the all-disabled state', () => {
    const ids = Object.values(MENU_ACTIONS).sort();
    expect(Object.keys(getMenuActionEnabled({ selectedHostUid: null })).sort()).toEqual(ids);
    expect(Object.keys(ALL_MENU_ACTIONS_DISABLED).sort()).toEqual(ids);
    expect(Object.values(ALL_MENU_ACTIONS_DISABLED).every((v) => v === false)).toBe(true);
  });

  it('leaves only About and Check for Updates enabled while no dashboard is shown', () => {
    expect(Object.keys(NO_DASHBOARD_MENU_ACTIONS).sort()).toEqual(Object.values(MENU_ACTIONS).sort());
    expect(Object.entries(NO_DASHBOARD_MENU_ACTIONS).filter(([, on]) => on).map(([id]) => id).sort())
      .toEqual([MENU_ACTIONS.about, MENU_ACTIONS.checkForUpdates].sort());
  });
});

describe('runMenuAction', () => {
  it.each([
    [MENU_ACTIONS.addHost, 'host/openAddHostModal', undefined],
    [MENU_ACTIONS.editHost, 'host/openEditHostModal', 'h1'],
    [MENU_ACTIONS.exportHosts, 'host/openImportExportModal', 'export'],
    [MENU_ACTIONS.importHosts, 'host/openImportExportModal', 'import'],
    [MENU_ACTIONS.serviceDashboard, 'layout/openTab', 'service_dashboard'],
    [MENU_ACTIONS.cmsAccountManagement, 'host/openCmsUserManagementModal', undefined],
    [MENU_ACTIONS.editCubridConfig, 'layout/openTab', 'edit_config:h1:cubridconf'],
    [MENU_ACTIONS.editBrokerConfig, 'layout/openTab', 'broker_config:h1'],
    [MENU_ACTIONS.editCmConfig, 'layout/openTab', 'edit_config:h1:cmconf'],
    [MENU_ACTIONS.editHaConfig, 'layout/openTab', 'edit_config:h1:haconf'],
    [MENU_ACTIONS.editDatabasesTxt, 'layout/openTab', 'edit_config:h1:databases'],
    [MENU_ACTIONS.serverVersion, 'host/openServerVersionModal', 'h1'],
    [MENU_ACTIONS.about, 'appBar/setAboutCubrid', true],
  ])('%s dispatches %s', (id, type, payload) => {
    const { handled, actions } = run(id);
    expect(handled).toBe(true);
    expect(actions).toEqual([{ type, payload }]);
  });

  it('explains a config editor click when no host is selected', () => {
    const { actions } = run(MENU_ACTIONS.editBrokerConfig, null);
    expect(actions).toEqual([
      {
        type: 'layout/showStatusModal',
        payload: { type: 'info', title: CM.noHostSelected, message: CM.selectHostHint },
      },
    ]);
  });

  it('ignores unknown ids', () => {
    expect(run('bogus')).toEqual({ handled: false, actions: [] });
  });

  it('opens the desktop workspace page on Switch Workspace, and is enabled with the dashboard only', () => {
    const navigate = vi.fn();
    const dispatch = vi.fn();
    expect(runMenuAction(MENU_ACTIONS.switchWorkspace, { dispatch, CM, selectedHostUid: null, navigate })).toBe(true);
    expect(navigate).toHaveBeenCalledWith('/desktop/workspace');
    expect(dispatch).not.toHaveBeenCalled();

    expect(getMenuActionEnabled({ selectedHostUid: null })[MENU_ACTIONS.switchWorkspace]).toBe(true);
    expect(NO_DASHBOARD_MENU_ACTIONS[MENU_ACTIONS.switchWorkspace]).toBe(false);
  });

  it('opens the update check', () => {
    const { handled, actions } = run(MENU_ACTIONS.checkForUpdates);
    expect(handled).toBe(true);
    expect(actions).toEqual([expect.objectContaining({ type: 'appBar/openUpdateCheck', payload: { source: 'manual' } })]);
  });
});

describe('switch workspace guard', () => {
  const switchWith = (extra) => {
    const dispatch = vi.fn();
    const navigate = vi.fn();
    runMenuAction(MENU_ACTIONS.switchWorkspace, { dispatch, CM, selectedHostUid: 'h1', navigate, ...extra });
    return { dispatch, navigate };
  };

  it('opens the workspace page when nothing is unsaved and no modal is open', () => {
    const { navigate, dispatch } = switchWith({ dirtyTabs: [], anyModalOpen: false });
    expect(navigate).toHaveBeenCalledWith('/desktop/workspace');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('asks first, without leaving, while a tab has unsaved changes', () => {
    const { navigate, dispatch } = switchWith({ dirtyTabs: ['edit_config:h1:cubridconf'] });
    expect(navigate).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: 'layout/askWorkspaceSwitch' });
  });

  it('does nothing while a modal is open', () => {
    const { navigate, dispatch } = switchWith({ dirtyTabs: ['t'], anyModalOpen: true });
    expect(navigate).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });
});

const switchWorkspaceWhileRunning = () => {
  const dispatch = vi.fn();
  const navigate = vi.fn();
  runMenuAction(MENU_ACTIONS.switchWorkspace, { dispatch, CM, selectedHostUid: 'h1', navigate, dirtyTabs: [], anyModalOpen: false, haRunning: true });
  return { navigated: navigate.mock.calls.length > 0, dispatched: dispatch.mock.calls.length > 0 };
};

describe('export and import workspace', () => {
  const runWith = (id, extra) => {
    const dispatch = vi.fn();
    const navigate = vi.fn();
    runMenuAction(id, { dispatch, CM, selectedHostUid: 'h1', navigate, dirtyTabs: [], anyModalOpen: false, ...extra });
    return { dispatch, navigate };
  };

  it('exports over the dashboard, unsaved changes and all', () => {
    const { navigate, dispatch } = runWith(MENU_ACTIONS.exportWorkspace, { dirtyTabs: ['edit_config:h1:cubridconf'] });
    expect(navigate).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: 'layout/openWorkspaceExport' });
  });

  it('imports through the workspace page, asking first while a tab has unsaved changes', () => {
    expect(runWith(MENU_ACTIONS.importWorkspace).navigate).toHaveBeenCalledWith('/desktop/workspace?do=import');
    const { navigate, dispatch } = runWith(MENU_ACTIONS.importWorkspace, { dirtyTabs: ['edit_config:h1:cubridconf'] });
    expect(navigate).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: 'layout/askWorkspaceSwitch', payload: 'import' });
  });

  it('neither switches nor imports while an HA node add runs (its wizard would be dropped), but exports', () => {
    expect(switchWorkspaceWhileRunning()).toEqual({ navigated: false, dispatched: false });
    const imp = runWith(MENU_ACTIONS.importWorkspace, { haRunning: true });
    expect(imp.navigate).not.toHaveBeenCalled();
    expect(imp.dispatch).not.toHaveBeenCalled();
    expect(runWith(MENU_ACTIONS.exportWorkspace, { haRunning: true }).dispatch).toHaveBeenCalledWith({ type: 'layout/openWorkspaceExport' });
  });

  it('does neither while a modal is open, and both are on only with the dashboard', () => {
    for (const id of [MENU_ACTIONS.exportWorkspace, MENU_ACTIONS.importWorkspace]) {
      const { navigate, dispatch } = runWith(id, { anyModalOpen: true });
      expect(navigate).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(getMenuActionEnabled({ selectedHostUid: null })[id]).toBe(true);
      expect(NO_DASHBOARD_MENU_ACTIONS[id]).toBe(false);
    }
  });
});
