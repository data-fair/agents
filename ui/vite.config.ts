import path from 'node:path'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { defineConfig } from 'vite'
import Vue from '@vitejs/plugin-vue'
import VueRouter from 'vue-router/vite'
import VueI18nPlugin from '@intlify/unplugin-vue-i18n/vite'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import Vuetify from 'vite-plugin-vuetify'
import microTemplate from '@data-fair/lib-utils/micro-template.js'
import { autoImports, componentsResolver, settingsPath } from '@data-fair/lib-vuetify/vite.js'
import { commonjsDeps } from '@koumoul/vjsf/utils/build.js'
// ports come from `dev/default.env`, overridden by `.env`, checked so a missing variable never becomes NaN
const envPort = (name: string) => {
  const port = Number(process.env[name])
  if (!Number.isInteger(port) || port <= 0) throw new Error(`missing or invalid ${name}, run "npm run dev-deps" to create .env from dev/default.env`)
  return port
}

// Every vuetify component and directive, as the deep imports vite-plugin-vuetify injects at transform
// time — which is why the dependency scan never sees them (see optimizeDeps below).
const vuetifyDir = path.dirname(createRequire(import.meta.url).resolve('vuetify/package.json'))
const vuetifyDeps = ['components', 'directives'].flatMap(kind =>
  readdirSync(path.join(vuetifyDir, 'lib', kind), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => `vuetify/${kind}/${entry.name}`))

export default defineConfig(({ command, isPreview }) => ({
  base: '/agents',
  // ALL the dependencies, known at startup. Left to discovery, vite finds a dependency the first time a
  // page imports it, re-optimises, and RELOADS every open page — mid-test, on a dev server whose cache
  // was just invalidated (a dependency or config change). That failed whichever e2e test was on screen,
  // a different one each run. The scan misses two kinds: the pages, reached only through the router's
  // virtual auto-routes module (hence `entries`), and the vuetify components the vuetify plugin injects.
  optimizeDeps: {
    entries: ['index.html', 'src/**/*.vue', 'src/**/*.ts'],
    include: [...commonjsDeps, 'ajv/dist/runtime/ucs2length', 'easymde', ...vuetifyDeps]
  },
  resolve: {
    alias: [
      { find: '~', replacement: path.resolve(import.meta.dirname, 'src/') },
      // The compiled vjsf forms import it with an interop only vite's dev mode satisfies: see the file.
      { find: /^ajv\/dist\/runtime\/ucs2length\.js$/, replacement: path.resolve(import.meta.dirname, 'src/utils/ajv-ucs2length.ts') }
    ]
  },
  html: {
    cspNonce: '{CSP_NONCE}'
  },
  plugins: [
    VueRouter({
      dts: './dts/typed-router.d.ts',
      // dev pages are never bundled; the vite command is reliable where an inherited NODE_ENV is not
      exclude: command === 'build' ? ['src/pages/_dev/**'] : []
    }),
    Vue({ template: { compilerOptions: { isCustomElement: (tag) => ['d-frame'].includes(tag) } } }),
    VueI18nPlugin(),
    Vuetify({ styles: { configFile: settingsPath } }),
    AutoImport({
      dts: './dts/auto-imports.d.ts',
      vueTemplate: true,
      imports: [
        ...(autoImports as any),
        {
          '~/context': ['$uiConfig', '$sitePath', '$cspNonce', '$apiPath', '$fetch']
        }
      ],
      dirs: [
        'src/utils',
        'src/composables'
      ]
    }),
    Components({ dts: './dts/components.d.ts', resolvers: [componentsResolver] }),
    {
      name: 'inject-site-context',
      async transformIndexHtml (html) {
        if (process.env.NODE_ENV !== 'development') return html
        const { uiConfigPath } = (await import('@data-fair/lib-express')).prepareUiConfig((await import('../api/src/ui-config.ts')).uiConfig)
        return microTemplate(html, { SITE_PATH: '', UI_CONFIG_PATH: uiConfigPath, THEME_CSS_HASH: '', PUBLIC_SITE_INFO_HASH: '' })
      }
    }
  ],
  experimental: {
    renderBuiltUrl (filename, { hostType }) {
      if (hostType === 'html') return '{SITE_PATH}/agents/' + filename
      return { relative: true }
    }
  },
  server: command === 'serve' && !isPreview
    ? { port: envPort('DEV_UI_PORT'), strictPort: true, hmr: { port: envPort('DEV_UI_HMR_PORT') } }
    : undefined
}))
