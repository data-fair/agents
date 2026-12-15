<template>
  <div
    class="change-diff text-body-small"
    data-testid="change-diff"
  >
    <div
      v-if="source.external"
      class="text-medium-emphasis mb-1"
      data-testid="change-external"
    >
      {{ source.server ? t('externalNamed', { server: source.server }) : t('external') }}
    </div>
    <div
      v-if="'unavailable' in change"
      class="text-medium-emphasis"
      data-testid="change-unavailable"
    >
      {{ t('unavailable') }}
    </div>
    <template v-else>
      <div
        class="d-flex align-center flex-wrap ga-2 mb-1"
        data-testid="change-target"
      >
        <span class="font-weight-medium">{{ target }}</span>
        <v-chip
          v-if="change.target.draft"
          size="x-small"
          data-testid="change-draft"
          label
        >
          {{ t('draft') }}
        </v-chip>
        <v-chip
          v-if="change.summary.equalsLive"
          size="x-small"
          data-testid="change-equals-live"
          label
        >
          {{ t('equalsLive') }}
        </v-chip>
        <v-chip
          v-if="change.summary.unsavedIncluded"
          size="x-small"
          data-testid="change-unsaved"
          label
        >
          {{ t('unsavedIncluded') }}
        </v-chip>
      </div>
      <div
        v-if="summary"
        class="mb-2"
        data-testid="change-summary"
      >
        {{ summary }}
      </div>
      <div
        v-if="groups.length"
        class="change-diff__body"
        data-testid="change-body"
      >
        <div
          v-for="group in groups"
          :key="group.path"
          class="mb-2"
          data-testid="change-group"
        >
          <div class="font-weight-medium">
            {{ group.title || group.path }}
          </div>
          <div
            v-for="(row, i) in group.rows"
            :key="i"
            :class="`change-diff__row--${row.kind}`"
            :data-testid="`change-row-${row.kind}`"
            class="change-diff__row"
          >
            <template v-if="row.kind === 'context'">
              {{ t(row.unit === 'items' ? 'unchangedItems' : 'unchangedLines', { n: Number(row.text) }, Number(row.text)) }}
            </template>
            <template v-else>
              <span
                v-if="row.kind !== 'value'"
                class="change-diff__sign"
              >{{ row.kind === 'add' ? '+' : '-' }}</span>{{ row.text }}
            </template>
          </div>
        </div>
      </div>
      <div
        v-if="hidden"
        class="text-medium-emphasis"
        data-testid="change-hidden"
      >
        {{ t('hidden', { n: hidden }) }}
      </div>
      <div
        v-if="change.cut"
        class="text-medium-emphasis"
        data-testid="change-cut"
      >
        {{ t('cut') }}
      </div>
      <div
        v-if="defaults"
        class="text-medium-emphasis"
        data-testid="change-defaults-stored"
      >
        {{ defaults.paths ? t('defaultsStored', { n: defaults.count, paths: defaults.paths }, defaults.count) : t('defaultsStoredUnnamed', { n: defaults.count }, defaults.count) }}
      </div>
    </template>
    <div class="text-body-small text-medium-emphasis mt-1">
      {{ t('computedAt', { at: time }) }}
    </div>
  </div>
</template>

<i18n lang="yaml">
en:
  unavailable: "What this call changes could not be read."
  draft: "draft"
  equalsLive: "restores the live version"
  unsavedIncluded: "includes earlier unsaved edits"
  unchangedLines: "1 unchanged line | {n} unchanged lines"
  unchangedItems: "1 unchanged item | {n} unchanged items"
  hidden: "… and {n} more rows not shown"
  cut: "The detail is truncated."
  computedAt: "computed at {at}"
  noChange: "No change."
  draftEdit: "Edit of a form draft: nothing is stored."
  fieldsChanged: "1 field changed | {n} fields changed"
  fieldsAdded: "1 field added | {n} fields added"
  fieldsRemoved: "1 field removed | {n} fields removed"
  linesAdded: "1 line added | {n} lines added"
  linesRemoved: "1 line removed | {n} lines removed"
  target: "\"{label}\""
  external: "Description given by this tool's server, outside the platform: check the arguments."
  externalNamed: "Description given by the server {server}, outside the platform: check the arguments."
  defaultsStored: "The save also stores 1 default value not stored before: {paths} | The save also stores {n} default values not stored before: {paths}"
  defaultsStoredUnnamed: "The save also stores 1 default value not stored before. | The save also stores {n} default values not stored before."
fr:
  unavailable: "Ce que cet appel modifie n'a pas pu être lu."
  draft: "brouillon"
  equalsLive: "rétablit la version en ligne"
  unsavedIncluded: "inclut des modifications précédentes non enregistrées"
  unchangedLines: "1 ligne inchangée | {n} lignes inchangées"
  unchangedItems: "1 élément inchangé | {n} éléments inchangés"
  hidden: "… et {n} autres lignes ou éléments non affichés"
  cut: "Le détail est tronqué."
  computedAt: "calculé à {at}"
  noChange: "Aucune modification."
  draftEdit: "Modification d'un brouillon de formulaire : rien n'est enregistré."
  fieldsChanged: "1 champ modifié | {n} champs modifiés"
  fieldsAdded: "1 champ ajouté | {n} champs ajoutés"
  fieldsRemoved: "1 champ retiré | {n} champs retirés"
  linesAdded: "1 ligne ajoutée | {n} lignes ajoutées"
  linesRemoved: "1 ligne retirée | {n} lignes retirées"
  target: "« {label} »"
  external: "Description fournie par le serveur de cet outil, extérieur à la plateforme : vérifiez les arguments."
  externalNamed: "Description fournie par le serveur {server}, extérieur à la plateforme : vérifiez les arguments."
  defaultsStored: "L'enregistrement stocke aussi 1 valeur par défaut qui n'était pas encore enregistrée : {paths} | L'enregistrement stocke aussi {n} valeurs par défaut qui n'étaient pas encore enregistrées : {paths}"
  defaultsStoredUnnamed: "L'enregistrement stocke aussi 1 valeur par défaut qui n'était pas encore enregistrée. | L'enregistrement stocke aussi {n} valeurs par défaut qui n'étaient pas encore enregistrées."
</i18n>

<script lang="ts" setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ReviewChange } from '@agents/shared/review-change'
import { changeRows, changeSource, defaultsStoredOf } from '~/utils/change-diff'

const props = defineProps<{ change: ReviewChange, server?: string }>()
const { t, locale } = useI18n()

const rows = computed(() => changeRows(props.change))
const source = computed(() => changeSource(props.change, props.server))
const defaults = computed(() => defaultsStoredOf(props.change))
const hidden = computed(() => rows.value.hidden)
// Per changed field, in order: the rows of one path sit together.
const groups = computed(() => {
  const out: Array<{ path: string, title?: string, rows: typeof rows.value.rows }> = []
  for (const row of rows.value.rows) {
    const last = out[out.length - 1]
    if (last?.path === row.path) last.rows.push(row)
    else out.push({ path: row.path, title: row.title, rows: [row] })
  }
  return out
})
const target = computed(() => {
  if ('unavailable' in props.change) return ''
  const { title, label } = props.change.target
  return [title, label ? t('target', { label }) : ''].filter(Boolean).join(' ')
})
const summary = computed(() => {
  if ('unavailable' in props.change) return ''
  const s = props.change.summary
  if (s.persists === false) return t('draftEdit')
  if (s.noChange) return t('noChange')
  // The non-zero parts only.
  const parts: Array<[string, number]> = [['fieldsChanged', s.fields.changed], ['fieldsAdded', s.fields.added], ['fieldsRemoved', s.fields.removed], ['linesAdded', s.lines.added], ['linesRemoved', s.lines.removed]]
  return parts.filter(([, n]) => n > 0).map(([key, n]) => t(key, { n }, n)).join(', ')
})
const time = computed(() => new Date(props.change.at).toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' }))
</script>

<style scoped>
.change-diff__body {
  max-height: 20em;
  overflow: auto;
}
.change-diff__row {
  font-family: monospace;
  white-space: pre-wrap;
  word-break: break-word;
  padding: 0 4px;
  border-left: 3px solid transparent;
}
/* The marker is the sign and the left border, not the hue alone; on-surface text reads on both themes. */
/* Not the theme's success colour: it is a pale container green, unreadable as a marker. */
.change-diff__row--add {
  background: rgba(46, 160, 67, 0.22);
  border-left-color: rgb(46, 160, 67);
}
.change-diff__row--remove {
  background: rgba(var(--v-theme-error), 0.22);
  border-left-color: rgb(var(--v-theme-error));
}
.change-diff__row--context {
  color: rgba(var(--v-theme-on-surface), 0.6);
  font-style: italic;
}
.change-diff__sign {
  display: inline-block;
  width: 1.2em;
  font-weight: bold;
}
</style>
