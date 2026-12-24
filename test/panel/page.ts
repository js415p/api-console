import fs from 'node:fs';
import path from 'node:path';
import type { Assets } from '../../src/server/index.ts';

const file = (name: string, type: string) => ({ type: `${type}; charset=utf-8`, body: fs.readFileSync(path.join(import.meta.dirname, name), 'utf8') });
export const PANEL_ASSETS: Assets = new Map([
  ['/', file('page.html', 'text/html')], ['/app.js', file('page.js', 'text/javascript')], ['/app.css', file('page.css', 'text/css')],
]);
