import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { loadHostInfo } from './app/core/host/host-info';

// Services read the platform (OS, PID, versions) synchronously, so it is loaded first.
loadHostInfo()
  .then(() => bootstrapApplication(App, appConfig))
  .catch((err) => console.error(err));
