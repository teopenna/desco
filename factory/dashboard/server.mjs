#!/usr/bin/env node
// Launcher for factory/dashboard/app.mts: checks the Node version before any factory code is loaded (#519).
import { requireNode } from '../bin/node-version.mjs';

requireNode();
await import('./app.mts');
