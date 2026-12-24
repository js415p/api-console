import fs from 'node:fs';
import path from 'node:path';
import type { StaticPage } from '../../src/server/index.ts';

const read = (name: string) => fs.readFileSync(path.join(import.meta.dirname, name), 'utf8');
export const PANEL_PAGE: StaticPage = { html: read('page.html'), script: read('page.js'), style: read('page.css') };
