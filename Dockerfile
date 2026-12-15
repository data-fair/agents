##########################
FROM node:24.24.0-alpine3.25@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS base

WORKDIR /app
ENV NODE_ENV=production

##########################
# runtime base: patched OS, and stripped of the build tooling the service
# never invokes (npm/corepack/yarn ship their own CVEs and `node index.ts`
# does not need them)
FROM base AS native-deps

RUN apk upgrade --no-cache && apk add --no-cache openssl
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
             /usr/local/bin/yarn /usr/local/bin/yarnpkg

##########################
FROM base AS package-strip

RUN apk add --no-cache jq moreutils
ADD package.json package-lock.json ./
RUN jq '.version="build"' package.json | sponge package.json
RUN jq '.version="build"' package-lock.json | sponge package-lock.json

##########################
FROM base AS installer

RUN apk add --no-cache python3 make g++ git jq moreutils
RUN npm i -g clean-modules@3.0.4
COPY --from=package-strip /app/package.json package.json
COPY --from=package-strip /app/package-lock.json package-lock.json
ADD ui/package.json ui/package.json
ADD api/package.json api/package.json
ADD shared/package.json shared/package.json
ADD lib-vue/package.json lib-vue/package.json
ADD lib-vuetify/package.json lib-vuetify/package.json
# full deps install used for types and ui building
# also used to fill the npm cache for faster install of api deps
RUN npm ci --omit=dev --no-audit --no-fund
# install dev dependencies for ui workspace
RUN npm install -w ui --include=dev --no-audit --no-fund

##########################
FROM installer AS types

ADD api/types api/types
ADD api/doc api/doc
ADD api/config api/config
# the socket protocol's frame schemas live in shared/ (see shared/agent-session-protocol.ts)
ADD shared shared
ADD ui/src/components ui/src/components
RUN npm run build-types

##########################
FROM installer AS ui

COPY --from=types /app/api/config api/config
COPY --from=types /app/api/types api/types
COPY --from=types /app/api/doc api/doc
COPY --from=types /app/shared shared
ADD /lib-vue lib-vue
ADD /lib-vuetify lib-vuetify
# The WHOLE api source, not the two files vite's config literally imports: `api/src/config.ts` pulls
# in the three boot validators (models/, mcp-servers/, nhi/ operations), each of which imports
# further, and naming them one by one is a list that silently rots — it had already rotted, and the
# image build failed with UNRESOLVED_IMPORT from the moment the MCP validator was added. It is 680K
# of TypeScript and nothing but `ui/dist` leaves this stage.
ADD /api/src api/src
ADD /ui ui
COPY --from=types /app/ui/src/components/vjsf ui/src/components/vjsf

RUN npm -w ui run build

##########################
FROM installer AS api-installer

RUN npm ci -w api --prefer-offline --omit=dev --omit=optional --no-audit --no-fund && \
    npx clean-modules --yes "!ramda/src/test.js"
RUN mkdir -p /app/api/node_modules

##########################
FROM native-deps AS main

COPY --from=api-installer /app/node_modules node_modules
ADD /api api
COPY --from=types /app/shared shared
COPY --from=types /app/api/types api/types
COPY --from=types /app/api/doc api/doc
COPY --from=types /app/api/config api/config
COPY --from=api-installer /app/api/node_modules api/node_modules
COPY --from=ui /app/ui/dist ui/dist
ADD /upgrade upgrade
# last file layer: an unchanged code base only rebuilds this one (BUILD.json differs at every build)
ADD package.json README.md LICENSE BUILD.json* ./

EXPOSE 8080
EXPOSE 9090

USER node
WORKDIR /app/api

CMD ["node", "--max-http-header-size", "64000", "index.ts"]
