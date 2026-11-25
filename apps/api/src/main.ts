import { loadConfig } from './config.js';
import { createApp } from './create-app.js';

const config = loadConfig(process.env);
const app = await createApp(config);
await app.listen(config.port);
