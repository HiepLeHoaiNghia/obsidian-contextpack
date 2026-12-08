import esbuild from 'esbuild';
import process from 'node:process';
import { mkdirSync } from 'node:fs';

const mode = process.argv[2] || 'dev';
const isProd = mode === 'production';
const isTest = mode === 'test';

const banner = `/*
ContextPack for Obsidian — Generated bundle.
Source code is available under the MIT license.
*/`;

if (isTest) {
  mkdirSync('.test-dist', { recursive: true });
  await esbuild.build({
    entryPoints: [
      'src/core/wikilink-parser.ts',
      'src/core/token-estimator.ts',
      'src/core/privacy-shield.ts',
      'src/core/graph-packer.ts',
      'src/core/context-compiler.ts',
      'src/core/polar-license.ts'
    ],
    outdir: '.test-dist',
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outExtension: { '.js': '.mjs' },
    sourcemap: 'inline',
    logLevel: 'warning'
  });
  process.exit(0);
}

const buildOptions = {
  banner: {
    js: banner
  },
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: [
    'obsidian',
    'electron',
    '@codemirror/autocomplete',
    '@codemirror/collab',
    '@codemirror/commands',
    '@codemirror/language',
    '@codemirror/lint',
    '@codemirror/search',
    '@codemirror/state',
    '@codemirror/view',
    '@lezer/common',
    '@lezer/highlight',
    '@lezer/lr'
  ],
  format: 'cjs',
  target: 'es2022',
  logLevel: 'info',
  sourcemap: isProd ? false : 'inline',
  treeShaking: true,
  minify: isProd,
  outfile: 'main.js'
};

if (isProd) {
  await esbuild.build(buildOptions);
  process.exit(0);
} else {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
}
