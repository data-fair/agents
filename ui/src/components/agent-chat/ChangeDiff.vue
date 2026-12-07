<template>
  <div
    class="change-diff text-body-small"
    data-testid="change-diff"
  >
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
          label
          data-testid="change-draft"
        >
          {{ t('draft') }}
        </v-chip>
        <v-chip
          v-if="change.summary.equalsLive"
          size="x-small"
          label
          data-testid="change-equals-live"
        >
          {{ t('equalsLive') }}
        </v-chip>
        <v-chip
          v-if="change.summary.unsavedIncluded"
          size="x-small"
          label
          data-testid="change-unsaved"
        >
          {{ t('unsavedIncluded') }}
        </v-chip>
      </div>
      <div
        class="mb-2"
        data-testid="change-summary"
      >
        {{ summary }}
      </div>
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
          class="change-diff__row"
          :class="`change-diff__row--${row.kind}`"
          :data-testid="`change-row-${row.kind}`"
        >
          <template v-if="row.kind === 'context'">
            {{ t('unchanged', { n: Number(row.text) }, Number(row.text)) }}
          </template>
          <template v-else>
            <span
              v-if="row.kind !== 'value'"
              class="change-diff__sign"
            >{{ row.kind === 'add' ? '+' : '-' }}</span>{{ row.text }}
          </template>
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
    </template>
    <div class="text-caption text-medium-emphasis mt-1">
      {{ t('computedAt', { at: time }) }}
    </div>
  </div>
</template>

<i18n lang="yaml">
fr:
  unavailable: "Ce que cet appel modifie n'a pas pu être lu."
  draft: "brouillon"
  equalsLive: "rétablit la version en ligne"
  unsavedIncluded: "inclut des modifications précédentes non enregistrées"
  unchanged: "aucune ligne inchangée | 1 ligne inchangée | {n} lignes inchangées"
  hidden: "… et {n} autres lignes non affichées"
  cut: "Le détail est tronqué."
  computedAt: "calculé à {at}"
  noChange: "Aucune modification."
  draftEdit: "Modification d'un brouillon de formulaire : rien n'est enregistré."
  counts: "{fields} champ(s) modifié(s), {added} ajouté(s), {removed} retiré(s) ; {lines} ligne(s) ajoutée(s), {linesRemoved} retirée(s)"
  target: "« {label} »"
en:
  unavailable: "What this call changes could not be read."
  draft: "draft"
  equalsLive: "restores the live version"
  unsavedIncluded: "includes earlier unsaved edits"
  unchanged: "no unchanged line | 1 unchanged line | {n} unchanged lines"
  hidden: "… and {n} more lines not shown"
  cut: "The detail is truncated."
  computedAt: "computed at {at}"
  noChange: "No change."
  draftEdit: "Edit of a form draft: nothing is stored."
  counts: "{fields} field(s) changed, {added} added, {removed} removed; {lines} line(s) added, {linesRemoved} removed"
  target: "\"{label}\""
</i18n>

<script lang="ts" setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ReviewChange } from '@agents/shared/review-change'
import { changeRows } from '~/utils/change-diff'

const props = defineProps<{ change: ReviewChange }>()
const { t, locale } = useI18n()

const rows = computed(() => changeRows(props.change))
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
  return t('counts', { fields: s.fields.changed, added: s.fields.added, removed: s.fields.removed, lines: s.lines.added, linesRemoved: s.lines.removed })
})
const time = computed(() => new Date(props.change.at).toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' }))
</script>

<style scoped>
.change-diff__row {
  font-family: monospace;
  white-space: pre-wrap;
  word-break: break-word;
  padding: 0 4px;
}
.change-diff__row--add {
  background: rgba(var(--v-theme-success), 0.18);
}
.change-diff__row--add .change-diff__sign {
  color: rgb(var(--v-theme-success));
  font-weight: bold;
}
.change-diff__row--remove {
  background: rgba(var(--v-theme-error), 0.18);
}
.change-diff__row--remove .change-diff__sign {
  color: rgb(var(--v-theme-error));
  font-weight: bold;
}
.change-diff__row--context {
  color: rgba(var(--v-theme-on-surface), 0.6);
  font-style: italic;
}
.change-diff__sign {
  display: inline-block;
  width: 1.2em;
}
</style>
