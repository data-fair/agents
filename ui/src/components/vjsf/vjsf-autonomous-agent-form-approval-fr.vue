<script setup>
// @ts-nocheck

import { StatefulLayout } from '@json-layout/core/state'
import { ref, shallowRef, getCurrentInstance, useSlots, computed } from 'vue'
import { useElementSize } from '@vueuse/core'

import Tree from '@koumoul/vjsf/components/tree.vue'
import { useVjsf, emits } from '@koumoul/vjsf/composables/use-vjsf.js'
import '@koumoul/vjsf/styles/vjsf.css'


import sectionNode from '@koumoul/vjsf/components/nodes/section.vue'

import radiogroupNode from '@koumoul/vjsf/components/nodes/radio-group.vue'


const localizeErrors = function localizeErrorsFr (errors) {
  if (!errors) return
  /** @type {(n: number, singular: string, plural: string) => string} */
  const count = (n, singular, plural) => `${n} ${n > 1 ? plural : singular}`
  /** @type {Record<string, string>} */
  const typeLabels = { string: 'un texte', number: 'un nombre', integer: 'un nombre entier', boolean: 'vrai ou faux', array: 'une liste', object: 'un objet', null: 'vide' }
  /** @type {(value: unknown) => string} */
  const show = (value) => {
    if (typeof value === 'string') return value
    if (value === true) return 'oui'
    if (value === false) return 'non'
    if (value === null) return 'vide'
    return JSON.stringify(value)
  }
  /** @type {(value: unknown) => unknown} */
  const num = (value) => typeof value === 'number' ? String(value).replace('.', ',') : value
  for (const error of errors) {
    const p = /** @type {Record<string, any>} */(error.params ?? {})
    let message
    switch (error.keyword) {
      case 'required':
      case 'dependentRequired':
      case 'dependencies':
        message = `Information obligatoire : ${p.missingProperty}`
        break
      case 'minLength':
        message = `Doit faire au moins ${count(p.limit, 'caractère', 'caractères')}`
        break
      case 'maxLength':
        message = `Doit faire au plus ${count(p.limit, 'caractère', 'caractères')}`
        break
      case 'minimum':
      case 'maximum':
      case 'exclusiveMinimum':
      case 'exclusiveMaximum':
      case 'formatMinimum':
      case 'formatMaximum':
      case 'formatExclusiveMinimum':
      case 'formatExclusiveMaximum':
        message = `Doit être ${p.comparison} ${num(p.limit)}`
        break
      case 'multipleOf':
        message = `Doit être un multiple de ${num(p.multipleOf)}`
        break
      case 'format':
        message = `Doit être au format ${p.format}`
        break
      case 'pattern':
        message = `Doit être au format ${p.pattern}`
        break
      case 'type':
        message = `Doit être ${String(p.type).split(',').map(type => typeLabels[type] ?? type).join(' ou ')}`
        break
      case 'enum':
        message = 'Doit être une des valeurs proposées'
        break
      case 'const':
        message = `Doit valoir ${show(p.allowedValue)}`
        break
      case 'minItems':
        message = `Doit contenir au moins ${count(p.limit, 'élément', 'éléments')}`
        break
      case 'maxItems':
      case 'additionalItems':
      case 'items':
      case 'unevaluatedItems':
        message = `Doit contenir au plus ${count(p.limit, 'élément', 'éléments')}`
        break
      case 'uniqueItems':
        message = 'Doit contenir des valeurs distinctes'
        break
      case 'contains':
        if (p.maxContains === undefined) message = `Doit contenir au moins ${count(p.minContains ?? 1, 'élément valide', 'éléments valides')}`
        else if (p.minContains === p.maxContains) message = `Doit contenir exactement ${count(p.maxContains, 'élément valide', 'éléments valides')}`
        else message = `Doit contenir entre ${p.minContains ?? 0} et ${count(p.maxContains, 'élément valide', 'éléments valides')}`
        break
      case 'minProperties':
        message = `Doit contenir au moins ${count(p.limit, 'propriété', 'propriétés')}`
        break
      case 'maxProperties':
        message = `Doit contenir au plus ${count(p.limit, 'propriété', 'propriétés')}`
        break
      case 'additionalProperties':
        message = `Propriété non autorisée : ${p.additionalProperty}`
        break
      case 'unevaluatedProperties':
        message = `Propriété non autorisée : ${p.unevaluatedProperty}`
        break
      case 'propertyNames':
        message = `Nom de propriété non valide : ${p.propertyName}`
        break
      case 'patternRequired':
        message = `Doit contenir une propriété au format ${p.missingPattern}`
        break
      case 'oneOf':
      case 'discriminator':
        message = 'Choisissez une valeur'
        break
      case 'anyOf':
        message = 'Doit correspondre à une des options'
        break
      case 'if':
        message = 'Valeur incompatible'
        break
      case 'not':
      case 'false schema':
        message = 'Valeur non autorisée'
        break
      default:
        message = 'Valeur non valide'
    }
    error.message = message
  }
};

const export0 = validate22;
const schema26 = {"$id":"export0","$ref":"https://github.com/data-fair/agents/autonomous-agent/form-approval#"};
const schema27 = {"$id":"https://github.com/data-fair/agents/autonomous-agent/form-approval","x-exports":["vjsf"],"x-vjsf":{"xI18n":true,"pluginsImports":["@koumoul/vjsf-markdown"]},"x-vjsf-locales":["en","fr"],"type":"object","additionalProperties":false,"required":[],"layout":{"title":null},"properties":{"approvalRoutes":{"type":"object","additionalProperties":false,"properties":{"write":{"type":"string","default":"reviewer","layout":{"comp":"radio-group","props":{"inline":true}},"title":"Modifications","oneOf":[{"const":"reviewer","title":"Revue automatique"},{"const":"reviewer+person","title":"Revue, puis confirmée par une personne"}],"__pointer":"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write","errorMessage":{"oneOf":"Choisissez une valeur"}},"destructive":{"type":"string","default":"reviewer+person","layout":{"comp":"radio-group","props":{"inline":true}},"title":"Opérations destructives","oneOf":[{"const":"reviewer","title":"Revue automatique"},{"const":"reviewer+person","title":"Revue, puis confirmée par une personne"}],"__pointer":"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive","errorMessage":{"oneOf":"Choisissez une valeur"}}},"layout":{"title":""},"__pointer":"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes","errorMessage":{}}},"__pointer":"https://github.com/data-fair/agents/autonomous-agent/form-approval#","errorMessage":{}};

function validate22(data, {instancePath="", parentData, parentDataProperty, rootData=data, dynamicAnchors={}}={}){
/*# sourceURL="export0" */;
let vErrors = null;
let errors = 0;
const evaluated0 = validate22.evaluated;
if(evaluated0.dynamicProps){
evaluated0.props = undefined;
}
if(evaluated0.dynamicItems){
evaluated0.items = undefined;
}
if(data && typeof data == "object" && !Array.isArray(data)){
for(const key0 in data){
if(!(key0 === "approvalRoutes")){
const err0 = {instancePath,schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key0},message:"must NOT have additional properties",schema:false,parentSchema:schema27,data};
if(vErrors === null){
vErrors = [err0];
}
else {
vErrors.push(err0);
}
errors++;
}
}
if(data.approvalRoutes !== undefined){
let data0 = data.approvalRoutes;
if(data0 && typeof data0 == "object" && !Array.isArray(data0)){
for(const key1 in data0){
if(!((key1 === "write") || (key1 === "destructive"))){
const err1 = {instancePath:instancePath+"/approvalRoutes",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key1},message:"must NOT have additional properties",schema:false,parentSchema:schema27.properties.approvalRoutes,data:data0};
if(vErrors === null){
vErrors = [err1];
}
else {
vErrors.push(err1);
}
errors++;
}
}
if(data0.write !== undefined){
let data1 = data0.write;
if(typeof data1 !== "string"){
const err2 = {instancePath:instancePath+"/approvalRoutes/write",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write/type",keyword:"type",params:{type: "string"},message:"must be string",schema:schema27.properties.approvalRoutes.properties.write.type,parentSchema:schema27.properties.approvalRoutes.properties.write,data:data1};
if(vErrors === null){
vErrors = [err2];
}
else {
vErrors.push(err2);
}
errors++;
}
const _errs8 = errors;
let valid3 = false;
let passing0 = null;
const _errs9 = errors;
if("reviewer" !== data1){
const err3 = {instancePath:instancePath+"/approvalRoutes/write",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write/oneOf/0/const",keyword:"const",params:{allowedValue: "reviewer"},message:"must be equal to constant",schema:"reviewer",parentSchema:schema27.properties.approvalRoutes.properties.write.oneOf[0],data:data1};
if(vErrors === null){
vErrors = [err3];
}
else {
vErrors.push(err3);
}
errors++;
}
var _valid0 = _errs9 === errors;
if(_valid0){
valid3 = true;
passing0 = 0;
}
const _errs10 = errors;
if("reviewer+person" !== data1){
const err4 = {instancePath:instancePath+"/approvalRoutes/write",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write/oneOf/1/const",keyword:"const",params:{allowedValue: "reviewer+person"},message:"must be equal to constant",schema:"reviewer+person",parentSchema:schema27.properties.approvalRoutes.properties.write.oneOf[1],data:data1};
if(vErrors === null){
vErrors = [err4];
}
else {
vErrors.push(err4);
}
errors++;
}
var _valid0 = _errs10 === errors;
if(_valid0 && valid3){
valid3 = false;
passing0 = [passing0, 1];
}
else {
if(_valid0){
valid3 = true;
passing0 = 1;
}
}
if(!valid3){
const err5 = {instancePath:instancePath+"/approvalRoutes/write",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write/oneOf",keyword:"oneOf",params:{passingSchemas: passing0},message:"must match exactly one schema in oneOf",schema:schema27.properties.approvalRoutes.properties.write.oneOf,parentSchema:schema27.properties.approvalRoutes.properties.write,data:data1};
if(vErrors === null){
vErrors = [err5];
}
else {
vErrors.push(err5);
}
errors++;
}
else {
errors = _errs8;
if(vErrors !== null){
if(_errs8){
vErrors.length = _errs8;
}
else {
vErrors = null;
}
}
}
if(errors > 0){
const emErrors0 = {"oneOf":[]};
const templates0 = {};
for(const err6 of vErrors){
if((((((err6.keyword !== "errorMessage") && (!err6.emUsed)) && (err6.instancePath === instancePath+"/approvalRoutes/write")) && (err6.keyword in emErrors0)) && (err6.schemaPath.indexOf("https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write") === 0)) && (/^\/[^\/]*$/.test(err6.schemaPath.slice(110)))){
emErrors0[err6.keyword].push(err6);
err6.emUsed = true;
}
}
for(const key2 in emErrors0){
if(emErrors0[key2].length){
const err7 = {instancePath:instancePath+"/approvalRoutes/write",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write/errorMessage",keyword:"errorMessage",params:{errors: emErrors0[key2]},message:key2 in templates0 ? templates0[key2]() : schema27.properties.approvalRoutes.properties.write.errorMessage[key2],schema:schema27.properties.approvalRoutes.properties.write.errorMessage,parentSchema:schema27.properties.approvalRoutes.properties.write,data:data1};
if(vErrors === null){
vErrors = [err7];
}
else {
vErrors.push(err7);
}
errors++;
}
}
const emErrs0 = [];
for(const err8 of vErrors){
if(!err8.emUsed){
emErrs0.push(err8);
}
}
vErrors = emErrs0;
errors = emErrs0.length;
}
}
if(data0.destructive !== undefined){
let data2 = data0.destructive;
if(typeof data2 !== "string"){
const err9 = {instancePath:instancePath+"/approvalRoutes/destructive",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive/type",keyword:"type",params:{type: "string"},message:"must be string",schema:schema27.properties.approvalRoutes.properties.destructive.type,parentSchema:schema27.properties.approvalRoutes.properties.destructive,data:data2};
if(vErrors === null){
vErrors = [err9];
}
else {
vErrors.push(err9);
}
errors++;
}
const _errs13 = errors;
let valid4 = false;
let passing1 = null;
const _errs14 = errors;
if("reviewer" !== data2){
const err10 = {instancePath:instancePath+"/approvalRoutes/destructive",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive/oneOf/0/const",keyword:"const",params:{allowedValue: "reviewer"},message:"must be equal to constant",schema:"reviewer",parentSchema:schema27.properties.approvalRoutes.properties.destructive.oneOf[0],data:data2};
if(vErrors === null){
vErrors = [err10];
}
else {
vErrors.push(err10);
}
errors++;
}
var _valid1 = _errs14 === errors;
if(_valid1){
valid4 = true;
passing1 = 0;
}
const _errs15 = errors;
if("reviewer+person" !== data2){
const err11 = {instancePath:instancePath+"/approvalRoutes/destructive",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive/oneOf/1/const",keyword:"const",params:{allowedValue: "reviewer+person"},message:"must be equal to constant",schema:"reviewer+person",parentSchema:schema27.properties.approvalRoutes.properties.destructive.oneOf[1],data:data2};
if(vErrors === null){
vErrors = [err11];
}
else {
vErrors.push(err11);
}
errors++;
}
var _valid1 = _errs15 === errors;
if(_valid1 && valid4){
valid4 = false;
passing1 = [passing1, 1];
}
else {
if(_valid1){
valid4 = true;
passing1 = 1;
}
}
if(!valid4){
const err12 = {instancePath:instancePath+"/approvalRoutes/destructive",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive/oneOf",keyword:"oneOf",params:{passingSchemas: passing1},message:"must match exactly one schema in oneOf",schema:schema27.properties.approvalRoutes.properties.destructive.oneOf,parentSchema:schema27.properties.approvalRoutes.properties.destructive,data:data2};
if(vErrors === null){
vErrors = [err12];
}
else {
vErrors.push(err12);
}
errors++;
}
else {
errors = _errs13;
if(vErrors !== null){
if(_errs13){
vErrors.length = _errs13;
}
else {
vErrors = null;
}
}
}
if(errors > 0){
const emErrors1 = {"oneOf":[]};
const templates1 = {};
for(const err13 of vErrors){
if((((((err13.keyword !== "errorMessage") && (!err13.emUsed)) && (err13.instancePath === instancePath+"/approvalRoutes/destructive")) && (err13.keyword in emErrors1)) && (err13.schemaPath.indexOf("https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive") === 0)) && (/^\/[^\/]*$/.test(err13.schemaPath.slice(116)))){
emErrors1[err13.keyword].push(err13);
err13.emUsed = true;
}
}
for(const key3 in emErrors1){
if(emErrors1[key3].length){
const err14 = {instancePath:instancePath+"/approvalRoutes/destructive",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive/errorMessage",keyword:"errorMessage",params:{errors: emErrors1[key3]},message:key3 in templates1 ? templates1[key3]() : schema27.properties.approvalRoutes.properties.destructive.errorMessage[key3],schema:schema27.properties.approvalRoutes.properties.destructive.errorMessage,parentSchema:schema27.properties.approvalRoutes.properties.destructive,data:data2};
if(vErrors === null){
vErrors = [err14];
}
else {
vErrors.push(err14);
}
errors++;
}
}
const emErrs1 = [];
for(const err15 of vErrors){
if(!err15.emUsed){
emErrs1.push(err15);
}
}
vErrors = emErrs1;
errors = emErrs1.length;
}
}
}
else {
const err16 = {instancePath:instancePath+"/approvalRoutes",schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/type",keyword:"type",params:{type: "object"},message:"must be object",schema:schema27.properties.approvalRoutes.type,parentSchema:schema27.properties.approvalRoutes,data:data0};
if(vErrors === null){
vErrors = [err16];
}
else {
vErrors.push(err16);
}
errors++;
}
if(errors > 0){
const emErrs2 = [];
for(const err17 of vErrors){
if(!err17.emUsed){
emErrs2.push(err17);
}
}
vErrors = emErrs2;
errors = emErrs2.length;
}
}
}
else {
const err18 = {instancePath,schemaPath:"https://github.com/data-fair/agents/autonomous-agent/form-approval#/type",keyword:"type",params:{type: "object"},message:"must be object",schema:schema27.type,parentSchema:schema27,data};
if(vErrors === null){
vErrors = [err18];
}
else {
vErrors.push(err18);
}
errors++;
}
if(errors > 0){
const emErrs3 = [];
for(const err19 of vErrors){
if(!err19.emUsed){
emErrs3.push(err19);
}
}
vErrors = emErrs3;
errors = emErrs3.length;
}
validate22.errors = vErrors;
return errors === 0;
}
validate22.evaluated = {"props":true,"dynamicProps":false,"dynamicItems":false};
function expression0(data,value,options,context,display,layout,readOnly,summary,validates
) {
return (layout.defaultData)
}function expression1(data,value,options,context,display,layout,readOnly,summary,validates
) {
return (layout.props)
}function expression2(data,value,options,context,display,layout,readOnly,summary,validates
) {
return ([{"const":"reviewer","title":"Revue automatique","key":"reviewer","value":"reviewer"},{"const":"reviewer+person","title":"Revue, puis confirmée par une personne","key":"reviewer+person","value":"reviewer+person"}])
}
const compiledLayout = {
  mainTree: "https://github.com/data-fair/agents/autonomous-agent/form-approval#",
  agentGuide: undefined,

  skeletonTrees: {
    "https://github.com/data-fair/agents/autonomous-agent/form-approval#": {
      title: "main",
      root: "https://github.com/data-fair/agents/autonomous-agent/form-approval#",
      refPointer: "https://github.com/data-fair/agents/autonomous-agent/form-approval#",
      discriminatorValue: undefined
    }
  },

  skeletonNodes: {
    "https://github.com/data-fair/agents/autonomous-agent/form-approval#": {
      title: undefined,
      key: "",
      pointer: "https://github.com/data-fair/agents/autonomous-agent/form-approval#",
      refPointer: "https://github.com/data-fair/agents/autonomous-agent/form-approval#",
      pure: true,
      propertyKeys: ["approvalRoutes"],
      roPropertyKeys: [],
      nullable: false,
      required: true,

      children: [
        "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes"
      ]
    },

    "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes": {
      title: undefined,
      key: "approvalRoutes",
      pointer: "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes",
      refPointer: "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes",
      pure: true,
      propertyKeys: ["write", "destructive"],
      roPropertyKeys: [],
      nullable: false,
      required: false,

      children: [
        "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write",
        "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive"
      ]
    },

    "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write": {
      title: "Modifications",
      key: "write",
      pointer: "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write",
      refPointer: "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write",
      pure: true,
      propertyKeys: [],
      roPropertyKeys: [],
      nullable: false,
      required: undefined
    },

    "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive": {
      title: "Opérations destructives",
      key: "destructive",
      pointer: "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive",
      refPointer: "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive",
      pure: true,
      propertyKeys: [],
      roPropertyKeys: [],
      nullable: false,
      required: undefined
    }
  },

  normalizedLayouts: {
    "https://github.com/data-fair/agents/autonomous-agent/form-approval#": {
      title: null,
      comp: "section",

      children: [{
        key: "approvalRoutes"
      }],

      defaultData: {},

      getDefaultData: {
        type: "js-eval",
        expr: "layout.defaultData",
        pure: true,
        dataAlias: "value",
        ref: 0
      }
    },

    "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes": {
      title: "",
      comp: "section",

      children: [{
        key: "write"
      }, {
        key: "destructive"
      }]
    },

    "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/write": {
      comp: "radio-group",

      props: {
        inline: true
      },

      getItems: {
        pure: true,
        type: "js-eval",
        dataAlias: "value",
        expr: "[{\"const\":\"reviewer\",\"title\":\"Revue automatique\",\"key\":\"reviewer\",\"value\":\"reviewer\"},{\"const\":\"reviewer+person\",\"title\":\"Revue, puis confirmée par une personne\",\"key\":\"reviewer+person\",\"value\":\"reviewer+person\"}]",
        immutable: true,
        ref: 2
      },

      label: "Modifications",
      defaultData: "reviewer",

      getDefaultData: {
        type: "js-eval",
        expr: "layout.defaultData",
        pure: true,
        dataAlias: "value",
        ref: 0
      },

      getProps: {
        type: "js-eval",
        expr: "layout.props",
        pure: true,
        dataAlias: "value",
        ref: 1
      }
    },

    "https://github.com/data-fair/agents/autonomous-agent/form-approval#/properties/approvalRoutes/properties/destructive": {
      comp: "radio-group",

      props: {
        inline: true
      },

      getItems: {
        pure: true,
        type: "js-eval",
        dataAlias: "value",
        expr: "[{\"const\":\"reviewer\",\"title\":\"Revue automatique\",\"key\":\"reviewer\",\"value\":\"reviewer\"},{\"const\":\"reviewer+person\",\"title\":\"Revue, puis confirmée par une personne\",\"key\":\"reviewer+person\",\"value\":\"reviewer+person\"}]",
        immutable: true,
        ref: 2
      },

      label: "Opérations destructives",
      defaultData: "reviewer+person",

      getDefaultData: {
        type: "js-eval",
        expr: "layout.defaultData",
        pure: true,
        dataAlias: "value",
        ref: 0
      },

      getProps: {
        type: "js-eval",
        expr: "layout.props",
        pure: true,
        dataAlias: "value",
        ref: 1
      }
    }
  },

  validates: {
    "https://github.com/data-fair/agents/autonomous-agent/form-approval#": export0
  },

  validationErrors: {},

  expressions: [
    expression0,
    expression1,
    expression2
  ],

  locale: "fr",

  messages: {
    errorOneOf: "Choisissez une valeur",
    errorRequired: "Information obligatoire",
    errorWithField: "{message} : {field}",
    addItem: "Ajouter un élément",
    delete: "Supprimer",
    edit: "Modifier",
    confirm: "Confirmer",
    close: "Fermer",
    actions: "Actions",
    duplicate: "Dupliquer",
    insertAfter: "Insérer après",
    copy: "Copier",
    paste: "Coller",
    sort: "Trier",
    up: "Déplacer vers le haut",
    down: "Déplacer vers le bas",
    showHelp: "Afficher l'aide",
    default: "défaut : ",
    name: "nom : ",
    examples: "Exemples : ",
    deprecated: "Attention, cette information est dépréciée.",
    keyboardDate: "JJ/MM/AAAA",
    keyboardDateTime: "JJ/MM/AAAA HH:mm"
  },

  components: {
    none: {
      name: "none"
    },

    slot: {
      name: "slot"
    },

    "composite-slot": {
      name: "composite-slot",
      composite: true
    },

    section: {
      name: "section",
      composite: true
    },

    tabs: {
      name: "tabs",
      composite: true
    },

    "vertical-tabs": {
      name: "vertical-tabs",
      composite: true
    },

    "expansion-panels": {
      name: "expansion-panels",
      composite: true
    },

    stepper: {
      name: "stepper",
      composite: true
    },

    card: {
      name: "card",
      composite: true
    },

    list: {
      name: "list",
      itemsBased: true,

      schema: {
        required: ["listEditMode", "listActions"],

        properties: {
          title: {
            type: "string"
          },

          listEditMode: {
            type: "string",

            enum: [
              "inline",
              "inline-single",
              "menu",
              "dialog"
            ]
          },

          listActions: {
            type: "array",

            items: {
              type: "string",

              enum: [
                "add",
                "edit",
                "delete",
                "sort",
                "duplicate",
                "insertAfter",
                "copy",
                "paste"
              ]
            }
          },

          clipboardKey: {
            type: "string"
          },

          itemTitle: {
            $ref: "https://json-layout.github.io/normalized-layout-keyword#/$defs/expression"
          },

          itemSubtitle: {
            $ref: "https://json-layout.github.io/normalized-layout-keyword#/$defs/expression"
          },

          itemCopy: {
            $ref: "https://json-layout.github.io/normalized-layout-keyword#/$defs/expression"
          },

          indexed: {
            type: "array",

            items: {
              type: "string"
            }
          },

          messages: {
            type: "object",
            additionalProperties: false,

            properties: {
              addItem: {
                type: "string"
              },

              delete: {
                type: "string"
              },

              edit: {
                type: "string"
              },

              duplicate: {
                type: "string"
              },

              insertAfter: {
                type: "string"
              },

              sort: {
                type: "string"
              }
            }
          }
        }
      }
    },

    "text-field": {
      name: "text-field",
      shouldDebounce: true,
      focusable: true,
      emitsBlur: true,

      schema: {
        properties: {
          placeholder: {
            type: "string"
          }
        }
      }
    },

    textarea: {
      name: "textarea",
      shouldDebounce: true,
      focusable: true,
      emitsBlur: true,

      schema: {
        properties: {
          placeholder: {
            type: "string"
          },

          rows: {
            type: "number"
          }
        }
      }
    },

    "number-field": {
      name: "number-field",
      shouldDebounce: true,
      focusable: true,

      schema: {
        properties: {
          step: {
            type: "number"
          },

          min: {
            type: "number"
          },

          max: {
            type: "number"
          },

          precision: {
            type: "number"
          },

          placeholder: {
            type: "string"
          }
        }
      }
    },

    checkbox: {
      name: "checkbox"
    },

    switch: {
      name: "switch"
    },

    slider: {
      name: "slider",
      shouldDebounce: true,

      schema: {
        properties: {
          step: {
            type: "number"
          },

          min: {
            type: "number"
          },

          max: {
            type: "number"
          }
        }
      }
    },

    "date-picker": {
      name: "date-picker",

      schema: {
        properties: {
          min: {
            type: "string",
            format: "date"
          },

          max: {
            type: "string",
            format: "date"
          },

          format: {
            type: "string",
            enum: ["date", "date-time"],
            default: "date"
          }
        }
      }
    },

    "date-time-picker": {
      name: "date-time-picker",

      schema: {
        properties: {
          min: {
            type: "string",
            format: "date-time"
          },

          max: {
            type: "string",
            format: "date-time"
          }
        }
      }
    },

    "time-picker": {
      name: "time-picker",

      schema: {
        properties: {
          min: {
            type: "string",
            format: "time"
          },

          max: {
            type: "string",
            format: "time"
          }
        }
      }
    },

    "color-picker": {
      name: "color-picker",
      shouldDebounce: true
    },

    select: {
      name: "select",
      focusable: true,
      itemsBased: true,
      multipleCompat: true,

      schema: {
        properties: {
          placeholder: {
            type: "string"
          }
        }
      }
    },

    autocomplete: {
      name: "autocomplete",
      focusable: true,
      itemsBased: true,
      multipleCompat: true,

      schema: {
        properties: {
          placeholder: {
            type: "string"
          }
        }
      }
    },

    combobox: {
      name: "combobox",
      focusable: true,
      itemsBased: true,
      multipleCompat: true,

      schema: {
        properties: {
          placeholder: {
            type: "string"
          }
        }
      }
    },

    "number-combobox": {
      name: "number-combobox",
      focusable: true,
      itemsBased: true,
      multipleCompat: true,

      schema: {
        properties: {
          placeholder: {
            type: "string"
          },

          step: {
            type: "number"
          },

          min: {
            type: "number"
          },

          max: {
            type: "number"
          }
        }
      }
    },

    "checkbox-group": {
      name: "checkbox-group",
      itemsBased: true,
      multipleCompat: true
    },

    "switch-group": {
      name: "switch-group",
      itemsBased: true,
      multipleCompat: true
    },

    "radio-group": {
      name: "radio-group",
      itemsBased: true
    },

    "file-input": {
      name: "file-input",
      focusable: true,
      multipleCompat: true,
      isFileInput: true,

      schema: {
        properties: {
          accept: {
            type: "string"
          },

          placeholder: {
            type: "string"
          }
        }
      }
    },

    "one-of-select": {
      name: "one-of-select",

      schema: {
        required: ["oneOfItems"],

        properties: {
          emptyData: {
            type: "boolean"
          },

          autocomplete: {
            type: "boolean"
          },

          oneOfItems: {
            type: "array",

            items: {
              $ref: "https://json-layout.github.io/normalized-layout-keyword#/$defs/one-of-item"
            }
          }
        }
      }
    },

    markdown: {
      name: "markdown",
      shouldDebounce: true,
      emitsBlur: true,
      focusable: true
    }
  },

  localizeErrors: localizeErrors
}

const nodeComponents = {
  
  "section": sectionNode,
  
  "radio-group": radiogroupNode,
    
}

const props = defineProps({
  modelValue: {
    type: null,
    default: null
  },
  options: {
    /** @type import('vue').PropType<import('@koumoul/vjsf/types.js').PartialVjsfOptions | null> */
    type: Object,
    default: null
  }
})

const emit = defineEmits(emits)


const { el, statefulLayout, stateTree } = useVjsf(
  null,
  computed(() => props.modelValue),
  computed(() => ({...props.options, components: {}})),
  nodeComponents,
  emit,
  null,
  null,
  computed(() => compiledLayout)
)

</script>

<template>
  <div
    ref="el"
    class="vjsf"
  >
    <tree
      v-if="statefulLayout && stateTree"
      :model-value="stateTree"
      :stateful-layout="statefulLayout"
    />
  </div>
</template>