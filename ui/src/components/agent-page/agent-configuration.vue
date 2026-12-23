<template>
  <!-- The agent's state, before what it is: whether it runs, who it acts as, and its removal. Each saves on its
       own, apart from the form's draft. -->
  <v-card
    variant="outlined"
    class="mb-4 pa-4"
    data-testid="autonomous-agent-status"
  >
    <div class="d-flex flex-wrap align-center ga-4">
      <!-- The agent's on/off state, not a field of the form: it saves at once, on its own. -->
      <v-switch
        :model-value="agent.enabled"
        :label="t('enabled')"
        :loading="toggling"
        :disabled="toggling"
        color="primary"
        density="compact"
        class="flex-grow-0"
        data-testid="autonomous-agent-enabled"
        inline
        @update:model-value="(value: boolean | null) => emit('toggleEnabled', !!value)"
      />
      <div
        class="flex-grow-1 d-flex flex-wrap align-center ga-2 text-body-medium"
        data-testid="autonomous-agent-identity"
      >
        <template v-if="agent.nhi?.clientId">
          <df-owner-avatar
            v-if="agent.avatarOwner"
            :owner="agent.avatarOwner"
            :size="24"
            :show-tooltip="false"
          />
          <span class="text-medium-emphasis">{{ t('identity', { name: agent.avatarOwner?.name ?? agent.title }) }}</span>
        </template>
        <!-- The identity is created in simple-directory from here, so the admin never leaves this UI.
             Not while editing: enrolling re-reads the agent, which would drop the unsaved edits. The hint
             is on a wrapper because a disabled button receives no hover. -->
        <template v-else>
          <span>{{ t('noIdentity') }}</span>
          <!-- What the identity will be in the organization: its own, in simple-directory, chosen as it is created. -->
          <identity-membership-fields
            v-model="enrolMembership"
            :account-id="accountId"
            fresh
            inline
          />
          <span :title="hasDiff ? t('saveFirst') : undefined">
            <v-btn
              :disabled="hasDiff || !enrolMembership.role"
              :loading="enrolling"
              :text="t('enrol')"
              color="warning"
              variant="flat"
              data-testid="autonomous-agent-enrol"
              @click="createIdentity()"
            />
          </span>
        </template>
      </div>
      <confirm-menu
        :action="removeAction"
        :title="t('deleteTitle')"
        :text="t('confirmDelete')"
        :yes-text="t('delete')"
        location="bottom end"
      >
        <template #activator="{ props: activatorProps }">
          <v-btn
            v-bind="activatorProps"
            :prepend-icon="mdiDelete"
            :text="t('delete')"
            color="warning"
            variant="text"
            data-testid="autonomous-agent-delete"
          />
        </template>
      </confirm-menu>
    </div>
  </v-card>

  <v-alert
    v-if="enrolError"
    :title="t('enrolFailed')"
    :text="enrolError"
    type="warning"
    variant="outlined"
    class="mb-2"
    data-testid="autonomous-agent-enrol-error"
  />
  <!-- Persistent: the agent and its identity now disagree, and only a later successful sync (or a reload)
       makes this stale. -->
  <v-alert
    v-if="syncError"
    :text="syncError"
    type="warning"
    variant="outlined"
    class="mb-2"
    data-testid="autonomous-agent-identity-sync-error"
  />

  <agent-avatar-field
    v-if="agent.avatarOwner"
    :agent="agent"
    class="mb-2"
    @changed="emit('changed')"
  />

  <df-section-tabs
    id="autonomous-agent-configuration"
    v-model="tab"
    :title="t('title')"
  >
    <template #actions>
      <div class="d-flex flex-wrap align-center ga-2">
        <form-actions
          :has-diff="hasDiff"
          :valid="valid"
          :loading="save.loading.value"
          @save="save.execute()"
          @cancel="reset()"
        />
      </div>
    </template>
    <!-- The tabs drawn here rather than through the `tabs` prop, which cannot carry a test id. -->
    <template #extension>
      <v-tabs
        v-model="tab"
        :optional="false"
        color="primary"
        show-arrows
      >
        <v-tab
          v-for="tabInfo in tabs"
          :key="tabInfo.key"
          :value="tabInfo.key"
          :prepend-icon="tabInfo.icon"
          :base-color="tabInfo.color"
          :color="tabInfo.color"
          :text="tabInfo.title"
          :data-testid="`autonomous-agent-config-tab-${tabInfo.key}`"
        />
      </v-tabs>
    </template>
    <template #windows>
      <!-- eager: every tab's form stays mounted, so the validity of the tabs not shown still gates the save -->
      <v-tabs-window-item
        value="mission"
        eager
      >
        <v-form v-model="partValid.mission">
          <vjsf-autonomous-agent-form-mission
            :model-value="parts.mission"
            :options="vjsfOptions"
            :locale="locale"
            @update:model-value="(data: any) => onPartUpdate('mission', data)"
          />
        </v-form>
      </v-tabs-window-item>
      <v-tabs-window-item
        value="tools"
        eager
      >
        <v-form v-model="partValid.tools">
          <vjsf-autonomous-agent-form-tools
            :model-value="parts.tools"
            :options="vjsfOptions"
            :locale="locale"
            @update:model-value="(data: any) => onPartUpdate('tools', data)"
          />
        </v-form>
      </v-tabs-window-item>
      <v-tabs-window-item
        value="security"
        eager
      >
        <!-- In the order a reader needs it: what the agent may do, who may make it act (and so borrows that),
             then what is checked before it changes anything. Each section titled from the schema. -->
        <section data-testid="autonomous-agent-security-rights">
          <h2 class="text-title-large mb-2">
            {{ t('sections.rights') }}
          </h2>
          <!-- Not part of the agent document: the identity's role, department and maximum scopes live on its NHI
               in simple-directory, which the organization's members page edits too. -->
          <p
            v-if="!agent.nhi?.clientId"
            class="text-body-medium text-medium-emphasis"
          >
            {{ t('rightsNeedIdentity') }}
          </p>
          <template v-else>
            <v-alert
              v-if="identityError"
              :text="identityError"
              type="error"
              variant="outlined"
              class="my-2"
              data-testid="autonomous-agent-scopes-error"
            />
            <v-form
              v-if="membership"
              v-model="membershipValid"
            >
              <identity-membership-fields
                v-model="membership"
                :account-id="accountId"
                :readonly="scopesElsewhere"
              />
            </v-form>
            <nhi-scopes-field
              v-model="scopes"
              :items="scopeItems"
              :readonly="scopesElsewhere"
              class="mt-2"
            />
            <v-alert
              v-if="unreachableHosts"
              :text="t('unreachableSites', { sites: unreachableHosts })"
              color="primary"
              variant="outlined"
              class="mt-4"
              data-testid="autonomous-agent-unreachable-sites"
            />
          </template>
        </section>
        <section
          class="mt-8"
          data-testid="autonomous-agent-security-instructors"
        >
          <h2 class="text-title-large mb-2">
            {{ schemaText('instructors', 'title') }}
          </h2>
          <!-- What adding someone here means, stated before the list rather than in a tooltip. -->
          <v-alert
            :text="schemaText('instructors', 'description')"
            type="warning"
            variant="outlined"
            density="compact"
            class="mb-2"
            data-testid="autonomous-agent-instructors-warning"
          />
          <v-form v-model="partValid.instructors">
            <vjsf-autonomous-agent-form-instructors
              :model-value="parts.instructors"
              :options="vjsfOptions"
              :locale="locale"
              @update:model-value="(data: any) => onPartUpdate('instructors', data)"
            />
          </v-form>
        </section>
        <section
          class="mt-8"
          data-testid="autonomous-agent-security-approval"
        >
          <h2 class="text-title-large mb-2">
            {{ schemaText('approvalRoutes', 'title') }}
          </h2>
          <p class="text-body-medium text-medium-emphasis mb-2">
            {{ schemaText('approvalRoutes', 'description') }}
          </p>
          <v-form v-model="partValid.approval">
            <vjsf-autonomous-agent-form-approval
              :model-value="parts.approval"
              :options="{ ...vjsfOptions, density: 'compact' }"
              :locale="locale"
              @update:model-value="(data: any) => onPartUpdate('approval', data)"
            />
          </v-form>
        </section>
      </v-tabs-window-item>
      <v-tabs-window-item
        value="memory"
        eager
      >
        <v-form v-model="partValid.memory">
          <vjsf-autonomous-agent-form-memory
            :model-value="parts.memory"
            :options="vjsfOptions"
            :locale="locale"
            @update:model-value="(data: any) => onPartUpdate('memory', data)"
          />
        </v-form>
        <!-- Memory is the autonomous agent's own and admin-only: it can hold what other instructors said.
             Shown even with memory turned off: the store keeps its notes, and the way to inspect or clean a
             suspect one is to switch memory off and then open it here. It saves on its own (a versioned
             store), so it is outside the draft and never counts in hasDiff. -->
        <agent-memory-panel
          :agent="agent"
          :account-type="accountType"
          :account-id="accountId"
          :can-configure="true"
          class="mt-4"
        />
      </v-tabs-window-item>
    </template>
  </df-section-tabs>
</template>

<i18n lang="yaml">
en:
  title: What the agent is and does
  enabled: Enabled
  identity: "Acts as its own identity: {name}"
  noIdentity: No identity yet, the agent cannot work.
  delete: Delete
  deleteTitle: Delete this autonomous agent?
  confirmDelete: Delete the autonomous agent, its conversations, its tasks and its identity?
  saved: Changes have been saved
  tabs:
    mission: Mission
    tools: Tools
    security: Security
    memory: Memory
  sections:
    rights: What the agent may do
  enrol: Create the identity
  enrolFailed: The identity of this autonomous agent could not be created
  saveFirst: Save or cancel your changes before creating the identity.
  rightsNeedIdentity: The agent's role, department and scopes are those of its identity, once created.
  identityRefused: "The directory refused the change to the identity, nothing was saved: {message}"
  syncFailed: "The agent is saved, but the directory did not accept the new name: {message}. The identity keeps the previous value."
  unreachableSites: "These sites of the organization use their own sign-in: the agent cannot act on them as itself, only anonymously: {sites}"
fr:
  title: Ce qu'est l'agent et ce qu'il fait
  enabled: Activé
  identity: "Agit sous sa propre identité : {name}"
  noIdentity: Pas encore d'identité, l'agent ne peut pas travailler.
  delete: Supprimer
  deleteTitle: Supprimer cet agent autonome ?
  confirmDelete: Supprimer l'agent, ses conversations, ses tâches et son identité ?
  saved: Les modifications ont été enregistrées
  tabs:
    mission: Mission
    tools: Outils
    security: Sécurité
    memory: Mémoire
  sections:
    rights: Ce que l'agent peut faire
  enrol: Créer l'identité
  enrolFailed: L'identité de cet agent autonome n'a pas pu être créée
  saveFirst: Enregistrez ou annulez vos modifications avant de créer l'identité.
  rightsNeedIdentity: Le rôle, le département et les portées de l'agent sont ceux de son identité, une fois créée.
  identityRefused: "L'annuaire a refusé la modification de l'identité, rien n'a été enregistré : {message}"
  syncFailed: "L'agent est enregistré, mais l'annuaire n'a pas accepté le nouveau nom : {message}. L'identité garde l'ancienne valeur."
  unreachableSites: "Ces sites de l'organisation ont leur propre authentification : l'agent ne peut pas y agir en son nom, seulement anonymement : {sites}"
</i18n>

<script lang="ts" setup>
import { computed, ref, shallowRef, toRaw, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { mdiBrain, mdiCardAccountDetailsOutline, mdiDelete, mdiShieldLockOutline, mdiToolboxOutline } from '@mdi/js'
import { useAsyncAction } from '@data-fair/lib-vue/async-action.js'
import { useLeaveGuard } from '@data-fair/lib-vue/leave-guard.js'
import { autonomousAgentNhiName, identityPatch, membershipPatch, type IdentityMembership } from '@agents/shared/autonomous-agent-identity'
import missionSlice from '../../../../api/doc/autonomous-agents/autonomous-agent-form-mission/schema.js'
import toolsSlice from '../../../../api/doc/autonomous-agents/autonomous-agent-form-tools/schema.js'
import instructorsSlice from '../../../../api/doc/autonomous-agents/autonomous-agent-form-instructors/schema.js'
import approvalSlice from '../../../../api/doc/autonomous-agents/autonomous-agent-form-approval/schema.js'
import autonomousAgentSchema from '../../../../api/types/autonomous-agent/schema.js'
import memorySlice from '../../../../api/doc/autonomous-agents/autonomous-agent-form-memory/schema.js'
import VjsfAutonomousAgentFormMission from '~/components/vjsf/vjsf-autonomous-agent-form-mission.vue'
import VjsfAutonomousAgentFormTools from '~/components/vjsf/vjsf-autonomous-agent-form-tools.vue'
import VjsfAutonomousAgentFormInstructors from '~/components/vjsf/vjsf-autonomous-agent-form-instructors.vue'
import VjsfAutonomousAgentFormApproval from '~/components/vjsf/vjsf-autonomous-agent-form-approval.vue'
import VjsfAutonomousAgentFormMemory from '~/components/vjsf/vjsf-autonomous-agent-form-memory.vue'
import AgentMemoryPanel from '~/components/agent-memory-panel.vue'
import AgentAvatarField from '~/components/agent-page/agent-avatar-field.vue'
import ConfirmMenu from '~/components/confirm-menu.vue'
import FormActions from '~/components/form-actions.vue'
import NhiScopesField from '~/components/agent-page/nhi-scopes-field.vue'
import IdentityMembershipFields from '~/components/agent-page/identity-membership-fields.vue'
import { sameScopes, scopesPatchValue, type ScopeRow } from '~/utils/nhi-scopes'
import { autonomousAgentEditDraft } from '~/utils/autonomous-agent-draft'
import { enrolmentErrorMessage } from '~/utils/autonomous-agent-enrolment-error'
import { rewriteSimpleDirectoryUrl } from '~/utils/simple-directory-url'
import { canonical } from '~/composables/use-settings-form'
import { useAutonomousAgentEnrolment } from '~/composables/use-autonomous-agent-enrolment'
import { $apiPath, $fetch, $sdUrl } from '~/context'

const props = defineProps<{
  agent: any
  accountType: string
  accountId: string
  /** The on/off switch is saving (the page saves it, from the stored agent). */
  toggling?: boolean
  /** The deletion of the agent, which leaves the page: the page's. */
  removeAction: ReturnType<typeof useAsyncAction>
}>()
// The page owns the agent, its on/off state and its deletion: a change here asks it to re-read, or to act.
const emit = defineEmits<{ changed: [], toggleEnabled: [enabled: boolean] }>()

const { t, locale } = useI18n()
const route = useRoute()
const router = useRouter()

// ---- one draft, edited through one vjsf form per slice ----

// Each slice is a part of the agent schema (api/doc/autonomous-agents/autonomous-agent-form-part.js): the
// fields of a form are read from its slice, so they cannot drift. A tab shows one slice, or several in sections.
type PartKey = 'mission' | 'tools' | 'instructors' | 'approval' | 'memory'
const PART_FIELDS: Record<PartKey, string[]> = {
  mission: Object.keys(missionSlice.properties),
  tools: Object.keys(toolsSlice.properties),
  instructors: Object.keys(instructorsSlice.properties),
  approval: Object.keys(approvalSlice.properties),
  memory: Object.keys(memorySlice.properties)
}
const partKeys = Object.keys(PART_FIELDS) as PartKey[]
const slicedFields = partKeys.flatMap(key => PART_FIELDS[key])
type TabKey = 'mission' | 'tools' | 'security' | 'memory'
const TAB_PARTS: Record<TabKey, PartKey[]> = {
  mission: ['mission'],
  tools: ['tools'],
  security: ['instructors', 'approval'],
  memory: ['memory']
}
const tabKeys = Object.keys(TAB_PARTS) as TabKey[]

/** A section's title or introduction, from the agent schema in the page's language: its slice leaves them out. */
const schemaText = (key: 'instructors' | 'approvalRoutes', annotation: 'title' | 'description'): string => {
  const property = (autonomousAgentSchema.properties as Record<string, any>)[key]
  return property[`x-i18n-${annotation}`]?.[locale.value] ?? property[annotation]
}

// The projection lives in a tested function, not inline: the write route treats its body as the whole
// writable document, so a property forgotten here would be silently wiped — and for nhi that un-enrols the
// agent. It also fills the defaults the forms materialize, so a page merely opened has nothing to save.
const draft = ref<Record<string, any>>({})
const saved = ref<Record<string, any>>({})
// The identity's membership (role, department) and maximum scopes, edited beside the draft: they are the NHI's in
// simple-directory, not the agent's. The membership is null until read, and stays so when it cannot be.
const membership = ref<IdentityMembership | null>(null)
const savedMembership = ref<IdentityMembership | null>(null)
const membershipValid = ref<boolean | null>(null)
const scopes = ref<string[]>([])
const savedScopes = ref<string[]>([])
const scopesElsewhere = ref(false)
const scopeItems = ref<ScopeRow[]>([])
const identityError = ref<string | null>(null)
const scopesChanged = computed(() => !scopesElsewhere.value && !sameScopes(scopes.value, savedScopes.value))
const membershipChange = computed(() => !scopesElsewhere.value && membership.value && savedMembership.value
  ? membershipPatch(savedMembership.value, membership.value)
  : null)
// What the identity is created with, from the button beside "no identity yet".
const enrolMembership = ref<IdentityMembership>({ role: 'user' })

const reset = () => {
  draft.value = autonomousAgentEditDraft(props.agent)
  saved.value = autonomousAgentEditDraft(props.agent)
  scopes.value = [...savedScopes.value]
  membership.value = savedMembership.value && { ...savedMembership.value }
}

const hasDiff = computed(() => scopesChanged.value || !!membershipChange.value || JSON.stringify(canonical(draft.value)) !== JSON.stringify(canonical(saved.value)))

// The agent is re-read after a change made outside this form — the status block's enabled switch saves on its
// own. Unsaved edits survive it: the stored agent becomes the new baseline, and only `enabled` (on no tab)
// is taken into the draft, so a later Save does not revert the switch.
watch(() => props.agent, (agent) => {
  if (!hasDiff.value) return reset()
  // Keeping `nhi` from the stale draft is safe only because the enrol button is disabled while hasDiff.
  saved.value = autonomousAgentEditDraft(agent)
  draft.value = { ...draft.value, enabled: saved.value.enabled }
}, { immediate: true })
useLeaveGuard(hasDiff, { locale })
defineExpose({ hasDiff })

/**
 * As in org-config-section.vue: each slice is kept as the exact object its form emitted, since vjsf only
 * ignores a modelValue that is the very object it emitted last, and re-deriving the slices on every edit
 * would reset the forms' internal state. They are re-derived when the draft changes from outside (load,
 * save, cancel, a pruned selection), and a slice whose content did not change keeps its
 * object, so that form is left alone.
 */
const pick = (source: Record<string, any>, keys: string[]) =>
  Object.fromEntries(keys.filter(key => source[key] !== undefined).map(key => [key, source[key]]))
const sameContent = (a: any, b: any) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

const parts = shallowRef<Record<PartKey, Record<string, any>>>({ mission: {}, tools: {}, instructors: {}, approval: {}, memory: {} })
let composed: Record<string, any> | null = null
watch(draft, (value) => {
  if (toRaw(value) === composed) return
  parts.value = Object.fromEntries(partKeys.map(key => {
    const part = pick(value, PART_FIELDS[key])
    return [key, sameContent(part, parts.value[key]) ? parts.value[key] : part]
  })) as Record<PartKey, Record<string, any>>
}, { immediate: true })

const onPartUpdate = (part: PartKey, data: Record<string, any>) => {
  parts.value = { ...parts.value, [part]: data }
  // what no tab shows (nhi, enabled) travels unchanged
  const unsliced = Object.fromEntries(Object.entries(draft.value).filter(([key]) => !slicedFields.includes(key)))
  composed = Object.assign(unsliced, ...partKeys.map(key => parts.value[key]))
  draft.value = composed!
}

// v-form reports null until validated: only an explicit false blocks the save
const partValid = ref<Record<PartKey, boolean | null>>({ mission: null, tools: null, instructors: null, approval: null, memory: null })
const valid = computed(() => partKeys.every(key => partValid.value[key] !== false) && membershipValid.value !== false)
const tabInvalid = (tab: TabKey) => TAB_PARTS[tab].some(key => partValid.value[key] === false) || (tab === 'security' && membershipValid.value === false)

// The tab lives in the query, apart from the page's own `tab`, so a reload or a shared link keeps it.
const tab = computed({
  get: () => tabKeys.includes(route.query.config as TabKey) ? route.query.config as string : 'mission',
  set: (value) => { router.replace({ query: { ...route.query, config: value } }) }
})
const TAB_ICONS: Record<TabKey, string> = {
  mission: mdiCardAccountDetailsOutline,
  tools: mdiToolboxOutline,
  security: mdiShieldLockOutline,
  memory: mdiBrain
}
const tabs = computed(() => tabKeys.map(key => ({
  key,
  icon: TAB_ICONS[key],
  title: t(`tabs.${key}`),
  color: tabInvalid(key) ? 'error' : undefined
})))

// ---- vjsf ----

/**
 * `context` is load-bearing, not decoration: the MCP server picker is an autocomplete whose getItems url
 * interpolates ${context.apiPath}/${context.accountType}/${context.accountId}, and the access-ref variants
 * of the instructors field use ${context.owner.*} — without these the pickers fetch a
 * broken url and silently offer nothing.
 *
 * `fetch` is json-layout's getItems fetcher, not the app's $fetch (which carries our API baseURL and would
 * prefix simple-directory urls into it, see use-autonomous-agent-enrolment.ts). The access-ref schema names
 * simple-directory urls root-absolute, so they are rewritten onto $sitePath here.
 */
const vjsfOptions = computed(() => ({
  validateOn: 'input' as const,
  // 'input', not 'blur': a toggle that only reaches the model on blur is read as unchanged by a save
  // clicked right after it — a checkbox flipped and then saved directly did nothing at all.
  updateOn: 'input' as const,
  density: 'comfortable' as const,
  titleDepth: 4,
  readOnlyPropertiesMode: 'hide' as const,
  initialValidation: 'always' as const,
  context: {
    apiPath: $apiPath,
    accountType: props.accountType,
    accountId: props.accountId,
    // the opt-in skills picker lists what this agent's servers publish (…/${context.agentId}/skills)
    agentId: props.agent.id,
    // the skills picker marks an unavailable skill in this language
    locale: locale.value,
    owner: { type: props.accountType, id: props.accountId }
  },
  fetch: async (url: string, fetchOptions: RequestInit) => {
    const response = await globalThis.fetch(rewriteSimpleDirectoryUrl(url, $sdUrl), { credentials: 'include', ...fetchOptions })
    return await response.json()
  }
}))

// ---- identity (federated with simple-directory, client-side) ----

const { enrolling, error: enrolError, enrol, syncIdentity, readScopes, readIdentity } = useAutonomousAgentEnrolment(props.accountType, props.accountId)

const syncError = ref<string | null>(null)

/**
 * The identity's name is the agent's title (its avatar's initials come from it). The name is written when the
 * identity is created and when the title changes; an identity named otherwise (an earlier naming rule, an edit
 * in the directory) is renamed here, once its configuration is opened by who may configure it.
 */
const resyncName = async (clientId: string, directoryName: string | undefined) => {
  const expected = autonomousAgentNhiName(props.agent.title)
  if (directoryName === undefined || directoryName === expected) return
  try {
    await syncIdentity(clientId, { name: expected })
  } catch (err) {
    syncError.value = t('syncFailed', { message: enrolmentErrorMessage(err) })
  }
}

const loadIdentity = async (clientId: string | undefined) => {
  if (!clientId) return
  readScopes().then(rows => { scopeItems.value = rows }).catch(() => { scopeItems.value = [] })
  try {
    const identity = await readIdentity(clientId)
    if (!identity.managedElsewhere) await resyncName(clientId, identity.name)
    savedScopes.value = identity.scopes
    savedMembership.value = identity.membership ?? null
    scopesElsewhere.value = identity.managedElsewhere
  } catch {
    // unreadable (not an organization admin, the directory down): shown, not editable
    savedScopes.value = []
    savedMembership.value = null
    scopesElsewhere.value = true
  }
  scopes.value = [...savedScopes.value]
  membership.value = savedMembership.value && { ...savedMembership.value }
}
watch(() => props.agent.nhi?.clientId, loadIdentity, { immediate: true })

// The organization's sites outside its issuer's realm, where it acts only anonymously. Read once, when the
// security tab is first shown: the read costs a token request.
const unreachableSites = ref<string[]>([])
const unreachableHosts = computed(() => unreachableSites.value.map(origin => new URL(origin).host).join(', '))
let sitesRead = false
watch([tab, () => props.agent.nhi?.clientId], async ([current, clientId]) => {
  if (current !== 'security' || !clientId || sitesRead) return
  sitesRead = true
  try {
    const session = await $fetch(`${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}/${props.agent.id}/session`)
    unreachableSites.value = session.unreachableSites ?? []
  } catch {
    // a failed token request is the enrolment's own diagnostic (the page header), not this warning's
    unreachableSites.value = []
  }
}, { immediate: true })

// Arriving from the creation menu whose enrolment failed: its reason (a transient notification there) is
// shown persistently, beside the retry button.
const arrivedWith = (window.history.state as any)?.enrolError
if (typeof arrivedWith === 'string' && arrivedWith) enrolError.value = arrivedWith

const createIdentity = async () => {
  try {
    await enrol(props.agent, enrolMembership.value)
    emit('changed')
  } catch {
    // enrolError carries simple-directory's own message, shown above the block.
  }
}

const save = useAsyncAction(async () => {
  const body = draft.value
  // Against the saved baseline, before it is replaced by the save: what changed for the identity.
  const patch = identityPatch(saved.value, body)
  const clientId = body.nhi?.clientId
  // The identity's rights first (membership, scopes), and a refusal stops the save: an administrator
  // narrowing them must never be left with a saved agent that still has the wider reach. The PUT follows
  // even when only they changed, since it is what drops the agent's sessions (forgetAgentSessions), so the
  // next turn carries the new rights. The baselines move only once the PUT is done: until then the change
  // stays pending, so a failed PUT leaves something to save again rather than new rights with the old
  // sessions still live.
  const writtenScopes = clientId && scopesChanged.value ? [...scopes.value] : undefined
  const writtenMembership = clientId && membershipChange.value ? { ...membership.value! } : undefined
  if (clientId && (writtenScopes || writtenMembership)) {
    try {
      await syncIdentity(clientId, {
        ...(writtenScopes ? { scopes: scopesPatchValue(writtenScopes) } : {}),
        ...(membershipChange.value ?? {})
      })
      identityError.value = null
    } catch (err) {
      identityError.value = t('identityRefused', { message: enrolmentErrorMessage(err) })
      throw err
    }
  }
  await $fetch(`${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}/${props.agent.id}`, {
    method: 'PUT', body, credentials: 'include'
  })
  if (writtenScopes) savedScopes.value = writtenScopes
  if (writtenMembership) savedMembership.value = writtenMembership
  if (clientId && patch) {
    try {
      await syncIdentity(clientId, patch)
      syncError.value = null
    } catch (err) {
      // The divergence is accepted (a read-only directory refuses it), never silent.
      syncError.value = t('syncFailed', { message: enrolmentErrorMessage(err) })
    }
  }
  // Saved: the agent re-read next is a fresh start, not a change to keep unsaved edits over.
  saved.value = body
  emit('changed')
}, { success: t('saved') })
</script>
