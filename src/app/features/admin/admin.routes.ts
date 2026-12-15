import { Routes } from '@angular/router';
import { Router } from '@angular/router';
import { inject } from '@angular/core';
import { adminGuard } from '@noatgnu/cupcake-core';
import { superuserGuard } from '../../core/guards/superuser.guard';
import { SiteConfig } from './site-config/site-config';
import { WorkerStatus } from './worker-status/worker-status';
import { StorageAdmin } from './storage-admin/storage-admin';
import { BackupAdmin } from './backup-admin/backup-admin';
import { WifiAdmin } from './wifi-admin/wifi-admin';
import { RemoteAccessAdmin } from './remote-access-admin/remote-access-admin';
import { PluginAdmin } from './plugin-admin/plugin-admin';
import { PowerAdmin } from './power-admin/power-admin';
import { BackupReplayRequests } from './backup-replay-requests/backup-replay-requests';
import { environment } from '../../../environments/environment';

const applianceGuard = () => {
  const router = inject(Router);
  if (!(environment as any).isAppliance) {
    return router.parseUrl('/home');
  }
  return true;
};

export const adminRoutes: Routes = [
  {
    path: '',
    redirectTo: 'site-config',
    pathMatch: 'full'
  },
  {
    path: 'site-config',
    component: SiteConfig,
    canActivate: [adminGuard],
    title: 'Site Configuration'
  },
  {
    path: 'replay-requests',
    component: BackupReplayRequests,
    canActivate: [adminGuard],
    title: 'Backup Replay Requests'
  },
  {
    path: 'worker-status',
    component: WorkerStatus,
    canActivate: [superuserGuard],
    title: 'Worker Status'
  },
  {
    path: 'storage',
    component: StorageAdmin,
    canActivate: [adminGuard, applianceGuard],
    title: 'Storage Management'
  },
  {
    path: 'backup',
    component: BackupAdmin,
    canActivate: [adminGuard, applianceGuard],
    title: 'Backup Management'
  },
  {
    path: 'wifi',
    component: WifiAdmin,
    canActivate: [adminGuard, applianceGuard],
    title: 'WiFi Management'
  },
  {
    path: 'remote-access',
    component: RemoteAccessAdmin,
    canActivate: [adminGuard, applianceGuard],
    title: 'Remote Access'
  },
  {
    path: 'plugins',
    component: PluginAdmin,
    canActivate: [adminGuard, applianceGuard],
    title: 'Plugins'
  },
  {
    path: 'power',
    component: PowerAdmin,
    canActivate: [adminGuard, applianceGuard, superuserGuard],
    title: 'Power'
  }
];
