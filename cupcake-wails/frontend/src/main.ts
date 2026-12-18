import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { AppComponent } from './app/app.component';

const agent = navigator.userAgent;
document.documentElement.dataset['platform'] = /Mac/.test(agent) ? 'macos' : /Windows/.test(agent) ? 'windows' : 'linux';
document.documentElement.classList.add('theme-native');

bootstrapApplication(AppComponent, appConfig)
  .catch((err) => console.error(err));
