// Testa que `firestore.rules` contem os blocos criticos esperados. Como o
// parser de Rules nao pode ser executado sem emulador Firestore, validamos
// a estrutura textual. Quando o ambiente tiver Java 21+ e o emulador,
// trocar por testes com `@firebase/rules-unit-testing` (asserts reais de
// `assertFails` / `assertSucceeds`).

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DOCUMENT_READER_ROLES,
  DOCUMENT_READER_TYPES,
} from '../../functions/src/process/documentIndex.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const RULES_PATH = join(HERE, '..', '..', 'firestore.rules')
const rules = readFileSync(RULES_PATH, 'utf-8')

describe('firestore.rules structure', () => {
  describe('regras v2 + servico', () => {
    it('declara rules_version = 2', () => {
      expect(rules).toMatch(/rules_version\s*=\s*['"]2['"]/)
    })

    it('declara service cloud.firestore', () => {
      expect(rules).toMatch(/service\s+cloud\.firestore\s*\{/)
    })

    // D6 revista (tela admin /admin/relatorio-carga, aprovada pelo Lucas): SO'
    // `config/cargoReportRecipients` tem match no cliente, admin-only e com
    // validacao de shape; o trigger segue lendo via Admin SDK. Os demais docs de
    // `config/*` continuam no catch-all `match /{document=**}` (negado).
    it('declara match /config/cargoReportRecipients admin-only com validacao de shape', () => {
      const block = rules.match(/match\s+\/config\/cargoReportRecipients\s*\{[^}]*\}/)
      expect(block).not.toBeNull()
      expect(block[0]).toMatch(/allow\s+read:\s*if\s+isAdmin\(\)\s*;/)
      expect(block[0]).toMatch(
        /allow\s+create,\s*update:\s*if\s+isAdmin\(\)\s*&&\s*isValidCargoReportRecipientsConfig\(\)\s*;/
      )
      expect(block[0]).toMatch(/allow\s+delete:\s*if\s+false\s*;/)
    })

    it('nao declara match curinga em config (so o doc cargoReportRecipients e aberto)', () => {
      expect(rules).not.toMatch(/match\s+\/config\/\{/)
    })

    // S2 do Relatorio de Carga: tabela mestra "Item x Emb." em doc unico. Admin grava,
    // admin e logistica leem; nenhum curinga em cargoReportCatalog (demais ids no catch-all).
    it('declara match /cargoReportCatalog/itemPackaging com leitura admin/logistica e escrita admin validada', () => {
      const block = rules.match(/match\s+\/cargoReportCatalog\/itemPackaging\s*\{[^}]*\}/)
      expect(block).not.toBeNull()
      expect(block[0]).toMatch(/allow\s+read:\s*if\s+isAdmin\(\)\s*\|\|\s*isLogistics\(\)\s*;/)
      expect(block[0]).toMatch(
        /allow\s+create,\s*update:\s*if\s+isAdmin\(\)\s*&&\s*isValidItemPackagingCatalog\(\)\s*;/
      )
      expect(block[0]).toMatch(/allow\s+delete:\s*if\s+false\s*;/)
    })

    it('nao declara match curinga em cargoReportCatalog (so o doc itemPackaging e aberto)', () => {
      expect(rules).not.toMatch(/match\s+\/cargoReportCatalog\/\{/)
    })

    it('isValidItemPackagingCatalog: hasOnly + hasAll das 10 chaves, limites, autoria e trava de versao', () => {
      const fn = rules.match(/function\s+isValidItemPackagingCatalog\s*\(\s*\)\s*\{[\s\S]*?\n\s{4}\}/)
      expect(fn).not.toBeNull()
      const body = fn[0]
      const keys = [
        'schemaVersion', 'version', 'items', 'itemCount', 'sourceFileName',
        'sourceSheetName', 'sourceSha256', 'importedAt', 'importedById', 'importedByName',
      ]
      const only = body.match(/keys\(\)\.hasOnly\(\[([^\]]*)\]\)/)
      const all = body.match(/keys\(\)\.hasAll\(\[([^\]]*)\]\)/)
      expect(only).not.toBeNull()
      expect(all).not.toBeNull()
      const parse = (match) => match[1].match(/'([^']+)'/g).map((item) => item.replace(/'/g, '')).sort()
      expect(parse(only)).toEqual([...keys].sort())
      expect(parse(all)).toEqual([...keys].sort())
      expect(body).toMatch(/items\.size\(\)\s*<=\s*5000/)
      expect(body).toMatch(/itemCount\s*==\s*request\.resource\.data\.items\.size\(\)/)
      expect(body).toMatch(/importedAt\s*==\s*request\.time/)
      expect(body).toMatch(/importedById\s*==\s*request\.auth\.uid/)
      expect(body).toMatch(/resource\.data\.version\s*\+\s*1/)
      expect(body).toMatch(/sourceSha256\.matches\('\^\[0-9a-f\]\{64\}\$'\)/)
    })

    // S9-D do Relatorio de Carga: embalagens por item + fornecedor em doc nomeado novo. Admin grava,
    // admin e logistica leem; o itemPackaging (S2) continua como esta.
    it('declara match /cargoReportCatalog/supplierPackaging com leitura admin/logistica e escrita admin validada', () => {
      const block = rules.match(/match\s+\/cargoReportCatalog\/supplierPackaging\s*\{[^}]*\}/)
      expect(block).not.toBeNull()
      expect(block[0]).toMatch(/allow\s+read:\s*if\s+isAdmin\(\)\s*\|\|\s*isLogistics\(\)\s*;/)
      expect(block[0]).toMatch(
        /allow\s+create,\s*update:\s*if\s+isAdmin\(\)\s*&&\s*isValidSupplierPackagingCatalog\(\)\s*;/
      )
      expect(block[0]).toMatch(/allow\s+delete:\s*if\s+false\s*;/)
    })

    it('isValidSupplierPackagingCatalog: hasOnly + hasAll das 8 chaves, tetos, 6 chaves por entrada, autoria e versao', () => {
      const fn = rules.match(/function\s+isValidSupplierPackagingCatalog\s*\(\s*\)\s*\{[\s\S]*?\n\s{4}\}/)
      expect(fn).not.toBeNull()
      const body = fn[0]
      const keys = ['schemaVersion', 'version', 'entries', 'entryCount', 'aliases', 'updatedAt', 'updatedById', 'updatedByName']
      const only = body.match(/keys\(\)\.hasOnly\(\[([^\]]*)\]\)/)
      const all = body.match(/keys\(\)\.hasAll\(\[([^\]]*)\]\)/)
      expect(only).not.toBeNull()
      expect(all).not.toBeNull()
      const parse = (match) => match[1].match(/'([^']+)'/g).map((item) => item.replace(/'/g, '')).sort()
      expect(parse(only)).toEqual([...keys].sort())
      expect(parse(all)).toEqual([...keys].sort())
      expect(body).toMatch(/entries\.size\(\)\s*<=\s*5000/)
      expect(body).toMatch(/aliases\.size\(\)\s*<=\s*1000/)
      expect(body).toMatch(/entryCount\s*==\s*request\.resource\.data\.entries\.size\(\)/)
      expect(body).toMatch(/entries\[0\]\.keys\(\)\.size\(\)\s*==\s*6/)
      expect(body).toMatch(/updatedAt\s*==\s*request\.time/)
      expect(body).toMatch(/updatedById\s*==\s*request\.auth\.uid/)
      expect(body).toMatch(/resource\.data\.version\s*\+\s*1/)
    })

    // S3 do Relatorio de Carga: formulario FR.CMX.001 em 2 docs nomeados por processo.
    // `current` so' admin grava; `conference` so' a logistica grava/fecha e o admin so' reabre (S7);
    // Tecnico/Faturamento nao leem.
    // Docs nomeados (e nao `match /cargoReport/{id}`) para o audit-vault-counts nao contar
    // uma colecao top-level nova; qualquer outro id cai no catch-all (negado).
    it('declara match /cargoReport/current (admin grava; admin e logistica leem) dentro de processes', () => {
      const processes = rules.match(/match\s+\/processes\/\{processId\}\s*\{[\s\S]*?\n {4}\}/)
      expect(processes).not.toBeNull()
      const block = processes[0].match(/match\s+\/cargoReport\/current\s*\{[^}]*\}/)
      expect(block).not.toBeNull()
      expect(block[0]).toMatch(/allow\s+read:\s*if\s+isAdmin\(\)\s*\|\|\s*isLogistics\(\)\s*;/)
      expect(block[0]).toMatch(
        /allow\s+create,\s*update:\s*if\s+isAdmin\(\)\s*&&\s*isValidCargoReportCurrent\(processId\)\s*&&\s*isAllowedCargoReportCurrentTransition\(processId\)\s*;/
      )
      expect(block[0]).toMatch(/allow\s+delete:\s*if\s+false\s*;/)
    })

    it('declara match /cargoReport/conference (logistica grava e fecha, admin so reabre, ambos leem) dentro de processes', () => {
      const processes = rules.match(/match\s+\/processes\/\{processId\}\s*\{[\s\S]*?\n {4}\}/)
      expect(processes).not.toBeNull()
      const block = processes[0].match(/match\s+\/cargoReport\/conference\s*\{[^}]*\}/)
      expect(block).not.toBeNull()
      expect(block[0]).toMatch(/allow\s+read:\s*if\s+isAdmin\(\)\s*\|\|\s*isLogistics\(\)\s*;/)
      expect(block[0]).toMatch(/allow\s+create,\s*update:\s*if\s+isValidCargoReportConference\(processId\)/)
      expect(block[0]).toMatch(/isLogistics\(\)\s*&&\s*isLogisticsCargoConferenceWrite\(processId\)/)
      expect(block[0]).toMatch(/isAdmin\(\)\s*&&\s*isAdminCargoConferenceReopen\(\)/)
      expect(block[0]).toMatch(/allow\s+delete:\s*if\s+false\s*;/)
    })

    it('nao declara match curinga em cargoReport (so os docs current e conference sao abertos)', () => {
      expect(rules).not.toMatch(/match\s+\/cargoReport\/\{/)
    })

    it('Tecnico e Faturamento nao leem cargoReport/current nem conference (leitura so admin/logistica)', () => {
      const blocks = rules.match(/match\s+\/cargoReport\/(?:current|conference)\s*\{[^}]*\}/g)
      expect(blocks).toHaveLength(2)
      for (const block of blocks) {
        expect(block).not.toMatch(/isDocumentReader|tecnico|faturamento/)
      }
    })

    // S10-J2: espelho das avarias, gravado so pelo trigger (Admin SDK); Tecnico/Faturamento leem so ele.
    it('declara match /cargoReport/damage (admin, logistica e leitor leem; ninguem grava) dentro de processes', () => {
      const processes = rules.match(/match\s+\/processes\/\{processId\}\s*\{[\s\S]*?\n {4}\}/)
      expect(processes).not.toBeNull()
      const blocks = processes[0].match(/match\s+\/cargoReport\/damage\s*\{[^}]*\}/g)
      expect(blocks).toHaveLength(1)
      expect(blocks[0]).toMatch(/allow\s+read:\s*if\s+isAdmin\(\)\s*\|\|\s*isLogistics\(\)\s*\|\|\s*isDocumentReader\(\)\s*;/)
      expect(blocks[0]).toMatch(/allow\s+create,\s*update,\s*delete:\s*if\s+false\s*;/)
      expect(blocks[0]).not.toMatch(/allow\s+(?:write|create|update|delete)[^;]*:\s*if\s+(?!false)/)
      expect((rules.match(/match\s+\/cargoReport\/damage\b/g) ?? []).length).toBe(1)
    })

    it('a trava conferenceNotice nao tem match (so Admin SDK; negado ao cliente)', () => {
      expect(rules).not.toMatch(/conferenceNotice/)
    })

    it('isValidCargoReportCurrent: hasOnly de 20 chaves e hasAll de 18 (autofill S9 e expectedPallets S11 opcionais), sem labeledBy/labelMadeBy, limites, revisao e autoria', () => {
      const fn = rules.match(/function\s+isValidCargoReportCurrent\s*\(\s*processId\s*\)\s*\{[\s\S]*?\n {4}\}/)
      expect(fn).not.toBeNull()
      const body = fn[0]
      // S9-E: o nfNumber LEGADO do current segue em 40 (so a conferencia aceita a lista de 1000).
      expect(body).toMatch(/nfNumber\.size\(\)\s*<=\s*40/)
      expect(body).not.toMatch(/nfNumber\.size\(\)\s*<=\s*1000/)
      const keys = [
        'schemaVersion', 'formCode', 'formRevision', 'revision', 'status', 'cargoType', 'titleSuffix',
        'rows', 'notes', 'receiptStatus', 'receivedDate', 'completedDate',
        'nfNumber', 'catalogVersion', 'lastGenerated', 'updatedAt', 'updatedById', 'updatedByName',
      ]
      const only = body.match(/keys\(\)\.hasOnly\(\[([^\]]*)\]\)/)
      const all = body.match(/request\.resource\.data\.keys\(\)\.hasAll\(\[([^\]]*)\]\)/)
      expect(only).not.toBeNull()
      expect(all).not.toBeNull()
      const parse = (match) => match[1].match(/'([^']+)'/g).map((item) => item.replace(/'/g, '')).sort()
      // S9: `autofill` entra no hasOnly e fica FORA do hasAll: relatorio e bundle antigos continuam gravando.
      // S11: idem `expectedPallets` (hasOnly 20, hasAll 18).
      expect(parse(only)).toEqual([...keys, 'autofill', 'expectedPallets'].sort())
      expect(parse(all)).toEqual([...keys].sort())
      expect(parse(only)).toHaveLength(20)
      expect(parse(all)).toHaveLength(18)
      expect(body).toMatch(/!\('autofill' in request\.resource\.data\)/)
      // S11: `expectedPallets` = int 1..9999 ou null, opcional e "pegajosa" (a chave gravada nao pode sumir).
      expect(body).toMatch(/!\('expectedPallets' in request\.resource\.data\)/)
      expect(body).toMatch(/request\.resource\.data\.expectedPallets\s*==\s*null/)
      expect(body).toMatch(/expectedPallets is int/)
      expect(body).toMatch(/expectedPallets\s*>=\s*1/)
      expect(body).toMatch(/expectedPallets\s*<=\s*9999/)
      expect(body).toContain(
        "(resource == null || !('expectedPallets' in resource.data) || 'expectedPallets' in request.resource.data)"
      )
      expect(body).toMatch(/autofill\.keys\(\)\.hasOnly\(\['schemaVersion', 'snapshotId', 'rows'\]\)/)
      expect(body).toMatch(/autofill\.schemaVersion\s*==\s*1/)
      expect(body).toMatch(/autofill\.snapshotId\.size\(\)\s*<=\s*40/)
      expect(body).toMatch(/autofill\.rows\.size\(\)\s*<=\s*200/)
      expect(body).toMatch(/exists\(\/databases\/\$\(database\)\/documents\/processes\/\$\(processId\)\)/)
      expect(body).toMatch(/formCode\s*==\s*'FR\.CMX\.001'/)
      expect(body).toMatch(/formRevision\s*==\s*'005'/)
      expect(body).toMatch(/rows\.size\(\)\s*<=\s*200/)
      expect(body).toMatch(/rows\[0\]\.keys\(\)\.size\(\)\s*==\s*13/)
      expect(body).toMatch(/cargoType\s+in\s+\[\s*'',\s*'FCL',\s*'LCL',\s*'CONSOLIDADO',\s*'AEREO'\s*\]/)
      expect(body).toMatch(/resource\s*==\s*null\s*\?\s*1\s*:\s*resource\.data\.revision\s*\+\s*1/)
      expect(body).toMatch(/updatedAt\s*==\s*request\.time/)
      expect(body).toMatch(/updatedById\s*==\s*request\.auth\.uid/)
      expect(body).toMatch(/updatedByName\s*==\s*myName\(\)/)
      expect(body).not.toMatch(/labeledBy|labelMadeBy/)
    })

    it('isValidCargoReportConference: hasOnly de 26 chaves e hasAll de 21 (palletsByRowId e damageByRowId S11 e unitsByRowId, partialPallets e unloadByUnit opcionais), mapas, recebimento, descarga (S8), fechamento e current existente', () => {
      const fn = rules.match(/function\s+isValidCargoReportConference\s*\(\s*processId\s*\)\s*\{[\s\S]*?\n {4}\}/)
      expect(fn).not.toBeNull()
      const body = fn[0]
      const keys = [
        'schemaVersion',
        'revision',
        'status',
        'okByRowId',
        'countOkByRowId',
        'labelsByRowId',
        'checkedByName',
        'receiptStatus',
        'receivedDate',
        'nfNumber',
        'notes',
        'unloadStartAt',
        'unloadEndAt',
        'labelingOk',
        'closedDate',
        'closedById',
        'closedByName',
        'closedDocumentId',
        'updatedAt',
        'updatedById',
        'updatedByName',
      ]
      const only = body.match(/keys\(\)\.hasOnly\(\[([^\]]*)\]\)/)
      const all = body.match(/request\.resource\.data\.keys\(\)\.hasAll\(\[([^\]]*)\]\)/)
      expect(only).not.toBeNull()
      expect(all).not.toBeNull()
      const parse = (match) => match[1].match(/'([^']+)'/g).map((item) => item.replace(/'/g, '')).sort()
      // S11 + conferencia por item: as 5 chaves opcionais entram no hasOnly (26) e ficam FORA do hasAll (21): bundle e conferencia antigos continuam gravando.
      expect(parse(only)).toEqual([...keys, 'palletsByRowId', 'damageByRowId', 'unitsByRowId', 'partialPallets', 'unloadByUnit'].sort())
      expect(parse(all)).toEqual([...keys].sort())
      expect(parse(only)).toHaveLength(26)
      expect(parse(all)).toHaveLength(21)
      for (const map of ['palletsByRowId', 'damageByRowId']) {
        expect(body).toContain(`!('${map}' in request.resource.data)`)
        expect(body).toMatch(new RegExp(`request\\.resource\\.data\\.${map} is map`))
        expect(body).toMatch(new RegExp(`request\\.resource\\.data\\.${map}\\.size\\(\\)\\s*<=\\s*200`))
        // "Pegajosa": depois de gravada, a chave nao pode sumir (bundle antigo recebe "Sem permissao" em vez de apagar dados).
        expect(body).toContain(`(resource == null || !('${map}' in resource.data) || '${map}' in request.resource.data)`)
      }
      // Conferencia por item: as 3 chaves novas ficam em funcao propria (a escrita que FECHA a conferencia chega perto do limite de 1000 expressoes).
      expect(body).toMatch(/&&\s*isValidCargoConferenceUnitKeys\(\)/)
      const unitKeys = rules.match(/function\s+isValidCargoConferenceUnitKeys\s*\(\s*\)\s*\{[\s\S]*?\n {4}\}/)
      expect(unitKeys).not.toBeNull()
      expect(unitKeys[0]).toMatch(/unitsByRowId',\s*\{\}\)/)
      expect(unitKeys[0]).toMatch(/u is map\s*&&\s*u\.size\(\)\s*<=\s*200/)
      expect(unitKeys[0]).toMatch(/p is list\s*&&\s*p\.size\(\)\s*<=\s*50\s*&&\s*\(p\.size\(\)\s*==\s*0\s*\|\|\s*p\[0\] is map\)/)
      expect(unitKeys[0]).toMatch(/l is map\s*&&\s*l\.size\(\)\s*<=\s*50/)
      // Pegajosas: nenhuma das 3 chaves ja gravadas (resource) pode sumir.
      expect(unitKeys[0]).toMatch(/resource == null\s*\|\|\s*\['unitsByRowId', 'partialPallets', 'unloadByUnit'\]\.toSet\(\)\.intersection\(resource\.data\.keys\(\)\.toSet\(\)\)\.hasOnly\(d\.keys\(\)\)/)
      // `countOkByRowId` segue igual (legado) e `notes` nao e travado (o legado pre-S7 copia `notes` do current).
      expect(body).toMatch(/notes\.size\(\)\s*<=\s*2000/)
      expect(body).toMatch(/exists\(\/databases\/\$\(database\)\/documents\/processes\/\$\(processId\)\/cargoReport\/current\)/)
      expect(body).toMatch(/okByRowId\.size\(\)\s*<=\s*200/)
      expect(body).toMatch(/okByRowId\.values\(\)\.hasOnly\(\[\s*true,\s*false\s*\]\)/)
      expect(body).toMatch(/countOkByRowId\.size\(\)\s*<=\s*200/)
      expect(body).toMatch(/countOkByRowId\.values\(\)\.hasOnly\(\[\s*true,\s*false\s*\]\)/)
      expect(body).toMatch(/labelsByRowId is map/)
      expect(body).toMatch(/labelsByRowId\.size\(\)\s*<=\s*200/)
      expect(body).toMatch(/checkedByName\.size\(\)\s*<=\s*120/)
      expect(body).toMatch(/status\s+in\s+\[\s*'aberta',\s*'fechada'\s*\]/)
      expect(body).toMatch(/receiptStatus\s+in\s+\[\s*'',\s*'com_ressalva',\s*'sem_ressalva'\s*\]/)
      // S10 (S9-E): na conferencia o nfNumber e uma lista de NFs ("NF1; NF2") de ate 1000 caracteres.
      expect(body).toMatch(/nfNumber\.size\(\)\s*<=\s*1000/)
      expect(body).not.toMatch(/nfNumber\.size\(\)\s*<=\s*40/)
      expect(body).toMatch(/notes\.size\(\)\s*<=\s*2000/)
      expect(body).toMatch(/closedByName\.size\(\)\s*<=\s*120/)
      expect(body).toMatch(/closedDocumentId\.size\(\)\s*<=\s*128/)
      expect(body).toMatch(/status\s*==\s*'fechada'\s*\?/)
      expect(body).toMatch(/resource\s*==\s*null\s*\?\s*1\s*:\s*resource\.data\.revision\s*\+\s*1/)
      expect(body).toMatch(/updatedByName\s*==\s*myName\(\)/)
    })

    // S8: descarga como texto sem fuso, fim >= inicio comparado como string, etiquetagem booleana e o vinculo
    // receivedDate = dia do inicio. O tempo total NAO e gravado (nenhuma chave nem calculo nas rules).
    it('S8: isValidCargoReportConference valida a descarga, a etiquetagem e o vinculo da data de recebimento', () => {
      const body = fnBody('isValidCargoReportConference')
      expect(body).toContain('unloadEndAt >= request.resource.data.unloadStartAt')
      expect(body).toContain('T([01][0-9]|2[0-3]):[0-5][0-9]$')
      expect(body).toContain('labelingOk is bool')
      expect(body).toContain("request.resource.data.receivedDate == request.resource.data.unloadStartAt.split('T')[0]")
      expect(body).not.toContain('unloadMinutes')
    })

    // S7: estados por area, travas e permissoes novas.
    function fnBody(name) {
      const fn = rules.match(new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n {4}\\}`))
      expect(fn, `funcao ${name} nao encontrada`).not.toBeNull()
      return fn[0]
    }

    it('S7: isCargoReportComexClosed e isCargoConferenceClosedNow leem current/conference (legado sem status = aberta)', () => {
      expect(fnBody('isCargoReportComexClosed')).toMatch(/cargoReport\/current\)\.data\.status\s*==\s*'concluido'/)
      const closed = fnBody('isCargoConferenceClosedNow')
      expect(closed).toMatch(/cargoReport\/conference\)/)
      expect(closed).toMatch(/data\.get\('status',\s*'aberta'\)\s*==\s*'fechada'/)
    })

    it('S7: isAllowedCargoReportCurrentTransition so deixa concluido voltar a rascunho com a conferencia aberta', () => {
      const body = fnBody('isAllowedCargoReportCurrentTransition')
      expect(body).toMatch(/resource\s*==\s*null/)
      expect(body).toMatch(/resource\.data\.status\s*==\s*'rascunho'/)
      expect(body).toMatch(/resource\.data\.status\s*==\s*'concluido'/)
      expect(body).toMatch(/request\.resource\.data\.status\s*==\s*'rascunho'/)
      expect(body).toContain('!isCargoConferenceClosedNow')
    })

    it('S7: isLogisticsCargoConferenceWrite trava nome, exige documento cargoReport proprio e COMEX fechado', () => {
      const body = fnBody('isLogisticsCargoConferenceWrite')
      expect(body).toMatch(/resource\s*==\s*null\s*\|\|\s*resource\.data\.get\('status',\s*'aberta'\)\s*==\s*'aberta'/)
      // Custo: o nome e' travado via updatedByName (o gate isValidCargoReportConference exige updatedByName == myName()).
      expect(body).toContain('checkedByName == request.resource.data.updatedByName')
      expect(body).toContain('isCargoReportComexClosed(processId)')
      expect(body).toContain('closedById == request.auth.uid')
      expect(body).toContain('closedByName == request.resource.data.updatedByName')
      expect(body).toMatch(/\.data\.type\s*==\s*'cargoReport'/)
      expect(body).toContain('uploadedById == request.auth.uid')
    })

    it('S7/S8: isAdminCargoConferenceReopen so muda revision, status, closed* e carimbos (descarga so ganha o padrao)', () => {
      const body = fnBody('isAdminCargoConferenceReopen')
      expect(body).toMatch(/resource\.data\.get\('status',\s*'aberta'\)\s*==\s*'fechada'/)
      expect(body).toMatch(/request\.resource\.data\.status\s*==\s*'aberta'/)
      const keys = body.match(/affectedKeys\(\)\.hasOnly\(\[([^\]]*)\]\)/)
      expect(keys).not.toBeNull()
      const parsed = keys[1].match(/'([^']+)'/g).map((item) => item.replace(/'/g, '')).sort()
      expect(parsed).toEqual(
        [
          'revision',
          'status',
          'closedDate',
          'closedById',
          'closedByName',
          'closedDocumentId',
          'unloadStartAt',
          'unloadEndAt',
          'labelingOk',
          'updatedAt',
          'updatedById',
          'updatedByName',
        ].sort()
      )
      expect(parsed).not.toContain('receivedDate')
      expect(body).toContain("resource.data.get('labelingOk', false)")
      expect(body).toContain("resource.data.get('unloadStartAt', '')")
      expect(body).toContain("resource.data.get('unloadEndAt', '')")
    })

    it('S7: documents create aceita cargoReport da logistica so no estado COMEX fechado; delete da logistica exclui cargoReport', () => {
      const match = rules.match(/match\s+\/documents\/\{documentId\}\s*\{([\s\S]*?)\n\s{6}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(
        /isLogistics\(\)\s*&&\s*request\.resource\.data\.type\s*==\s*'cargoReport'\s*&&\s*isCargoReportComexClosed\(processId\)\s*&&\s*!isCargoConferenceClosedNow\(processId\)/
      )
      expect(body).toMatch(/isLogistics\(\)\s*&&\s*request\.resource\.data\.type\s*==\s*'containerWash'/)
      expect(body).toMatch(/allow\s+delete:[\s\S]*resource\.data\.type\s*!=\s*'cargoReport'/)
    })
  })

  describe('funcoes auxiliares (S3 / custom claims)', () => {
    it('declara myRoleClaims() lendo de request.auth.token', () => {
      expect(rules).toMatch(/function\s+myRoleClaims\s*\(\s*\)\s*\{[^}]*request\.auth\.token[^}]*\}/)
    })

    it('declara myStatusClaims() lendo de request.auth.token', () => {
      expect(rules).toMatch(/function\s+myStatusClaims\s*\(\s*\)\s*\{[^}]*request\.auth\.token[^}]*\}/)
    })

    it('myRole() le SO de claims (sem fallback para profile — L18)', () => {
      // A partir de Sprint 5.1 (2026-06-30), myRole() e' apenas
      // myRoleClaims(). Sem fallback para myProfile() — a unica fonte
      // de verdade de role/status agora sao as custom claims.
      const match = rules.match(/function\s+myRole\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/myRoleClaims\s*\(\s*\)/)
      // NUNCA chama myProfile() no caminho de leitura de role.
      expect(body).not.toMatch(/myProfile\s*\(\s*\)/)
    })

    it('myStatus() le SO de claims (sem fallback para profile — L18)', () => {
      const match = rules.match(/function\s+myStatus\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/myStatusClaims\s*\(\s*\)/)
      expect(body).not.toMatch(/myProfile\s*\(\s*\)/)
    })
  })

  describe('colecoes esperadas', () => {
    const expectedCollections = [
      'announcements',
      'forecastSettings',
      'news',
      'externalNews',
      'externalNewsDlq',
      'barra',
      'processes',
      'notifications',
      'users',
      'userCredentials',
      'audits',
      'supportTickets',
      // PR 3 (Importar do DBCorp): referencia do ERP, so admin.
      'erpSnapshots',
      'erpProcessHints',
      // Leitura da FUP pelo ADMB Hub: so admin, escrita so pelo Admin SDK.
      'erpFupSync',
      'erpFupItems',
      'erpFupFinance',
      'erpFupPlanilha',
      // Integracao Next Shipping: so admin, escrita so pelo Admin SDK.
      'nextShippingSync',
      'nextShippingShipments',
      'nextShippingProposals',
      // C1 do Controle: tarifas por vigencia e controles, so admin.
      'controlTariffs',
      'controls',
      // C4 do Controle: precos do FUP do DBCorp por pedido (excecao D-2), so admin.
      'controlFupPrices',
      // C5 do Controle: lavagens de conteiner, so admin.
      'controlWashes',
      // C9 do Controle: historico de alteracoes do controle, so admin, so acrescimo.
      'controlHistory',
      // Aviso "Atualizacoes" das integracoes: so admin; cliente so marca como visto.
      'integrationUpdates',
    ]

    for (const collection of expectedCollections) {
      it(`declara match /${collection}/{docId}`, () => {
        // O pattern pode ser `match /<col>/{docId} {` ou `match /<col>/{processId} {` etc.
        const re = new RegExp(`match\\s+/${collection}/\\{[a-zA-Z]+\\}\\s*\\{`)
        expect(rules, `colecao ${collection} nao encontrada em firestore.rules`).toMatch(re)
      })
    }

    it('declara a subcollection processes/{pid}/messages/{mid}', () => {
      // As regras aninham `match /messages/{messageId} {` dentro de `match /processes/{processId} {`
      expect(rules).toMatch(/match\s+\/processes\/\{processId\}\s*\{[\s\S]*match\s+\/messages\/\{messageId\}\s*\{/)
    })

    it('declara a subcollection processes/{pid}/events/{eventId} (F17.1b)', () => {
      expect(rules).toMatch(/match\s+\/processes\/\{processId\}\s*\{[\s\S]*match\s+\/events\/\{eventId\}\s*\{/)
    })

    it('match /events/{eventId} permite leitura so admin/logistica (F18a Decisao 10) e write: if false', () => {
      const match = rules.match(/match\s+\/events\/\{eventId\}\s*\{([\s\S]*?)\n\s{6}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/allow\s+read:\s*if\s+isAdmin\s*\(\s*\)\s*\|\|\s*isLogistics\s*\(\s*\)/)
      expect(body).toMatch(/allow\s+create,\s*update,\s*delete:\s*if\s+false/)
    })

    it('declara a subcollection processes/{pid}/documents/{documentId} (F18a)', () => {
      expect(rules).toMatch(/match\s+\/processes\/\{processId\}\s*\{[\s\S]*match\s+\/documents\/\{documentId\}\s*\{/)
    })

    it('match /documents/{documentId} so permite update do vinculo Invoice->Packing List, do nome do documento adicional/COA ou do vinculo do COA a uma PO (admin), leitura so admin/logistica', () => {
      const match = rules.match(/match\s+\/documents\/\{documentId\}\s*\{([\s\S]*?)\n\s{6}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(
        /allow\s+read:\s*if\s+isAdmin\s*\(\s*\)\s*\|\|\s*isLogistics\s*\(\s*\)\s*\|\|\s*\(\s*isDocumentReader\s*\(\s*\)\s*&&\s*isDocumentReaderType\s*\(\s*resource\.data\.type\s*\)\s*\)\s*;/
      )
      expect(body).toMatch(
        /allow\s+update:\s*if\s+isAdmin\s*\(\s*\)\s*&&\s*\(\s*isValidInvoicePackingListLinkUpdate\s*\(\s*\)\s*\|\|\s*isValidAdditionalDocumentRenameUpdate\s*\(\s*\)\s*\|\|\s*isValidCoaPurchaseOrderLinkUpdate\s*\(\s*processId\s*\)\s*\)\s*;/
      )
      expect(body).toMatch(/isValidProcessDocumentCreate\s*\(\s*processId\s*\)/)
    })

    it('isValidAdditionalDocumentRenameUpdate so aceita description + carimbos, type other ou coaOriginal (sem trocar o type), 1..120', () => {
      const match = rules.match(/function\s+isValidAdditionalDocumentRenameUpdate\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/resource\.data\.type\s+in\s*\[\s*'other'\s*,\s*'coaOriginal'\s*\]/)
      expect(body).toMatch(/request\.resource\.data\.type\s*==\s*resource\.data\.type/)
      // Nenhum outro tipo (BL, invoice, relatorio...) ganha renomear.
      expect(body).not.toMatch(/'bl'|'invoice'|'packingList'|'cargoReport'|'fispq'|'containerWash'/)
      expect(body).toMatch(
        /affectedKeys\(\)\s*\.hasOnly\(\s*\[\s*'description'\s*,\s*'descriptionUpdatedAt'\s*,\s*'descriptionUpdatedById'\s*\]\s*\)/
      )
      expect(body).toMatch(/descriptionUpdatedAt\s*==\s*request\.time/)
      expect(body).toMatch(/descriptionUpdatedById\s*==\s*request\.auth\.uid/)
      expect(body).toMatch(/description\.size\(\)\s*>=\s*1/)
      expect(body).toMatch(/description\.size\(\)\s*<=\s*120/)
    })

    it('isValidCoaPurchaseOrderLinkUpdate: so coaOriginal, so CONSOLIDADO, so poNumber + carimbos (1..64, request.time, uid)', () => {
      const match = rules.match(/function\s+isValidCoaPurchaseOrderLinkUpdate\s*\(\s*processId\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/resource\.data\.type\s*==\s*'coaOriginal'/)
      expect(body).toMatch(/request\.resource\.data\.type\s*==\s*'coaOriginal'/)
      expect(body).toMatch(/processes\/\$\(processId\)\)\.data\.get\(\s*'category'\s*,\s*''\s*\)\s*==\s*'CONSOLIDADO'/)
      // Nenhum outro tipo ganha o vinculo da PO.
      expect(body).not.toMatch(/'bl'|'invoice'|'packingList'|'cargoReport'|'fispq'|'containerWash'|'other'/)
      expect(body).toMatch(
        /affectedKeys\(\)\s*\.hasOnly\(\s*\[\s*'poNumber'\s*,\s*'poNumberUpdatedAt'\s*,\s*'poNumberUpdatedById'\s*\]\s*\)/
      )
      expect(body).toMatch(/request\.resource\.data\.poNumber\s+is\s+string/)
      expect(body).toMatch(/poNumber\.size\(\)\s*>=\s*1/)
      expect(body).toMatch(/poNumber\.size\(\)\s*<=\s*64/)
      expect(body).toMatch(/poNumberUpdatedAt\s*==\s*request\.time/)
      expect(body).toMatch(/poNumberUpdatedById\s*==\s*request\.auth\.uid/)
    })

    it('isValidCoaPurchaseOrderScope: COA no CONSOLIDADO exige poNumber e fora dele nao pode ter; so COA e afetado; chamada no create', () => {
      const match = rules.match(/function\s+isValidCoaPurchaseOrderScope\s*\(\s*processId\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/request\.resource\.data\.type\s*!=\s*'coaOriginal'/)
      expect(body).toMatch(/processes\/\$\(processId\)\)\.data\.get\(\s*'category'\s*,\s*''\s*\)\s*==\s*'CONSOLIDADO'/)
      expect(body).toMatch(/==\s*\(\s*'poNumber'\s+in\s+request\.resource\.data\s*\)/)
      const create = rules.match(/function\s+isValidProcessDocumentCreate\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(create).not.toBeNull()
      expect(create[1]).toMatch(/&&\s*isValidCoaPurchaseOrderScope\s*\(\s*processId\s*\)/)
      // Definicao + chamada: nenhuma outra referencia solta.
      expect(rules.match(/isValidCoaPurchaseOrderScope\s*\(\s*processId\s*\)/g)).toHaveLength(2)
    })

    it('COA por PO: slot e storagePath do COA nao levam a PO (regex do slot e bloco sem escopo inalterados)', () => {
      const storage = rules.match(/function\s+isValidProcessDocumentStoragePath\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(storage).not.toBeNull()
      // O ramo com `poNumber` no caminho e' so' invoice/packingList.
      const before = storage[1].slice(0, storage[1].indexOf('poNumber'))
      const poBranch = before.split('|| (').pop()
      expect(poBranch).toMatch(/'invoice'/)
      expect(poBranch).not.toMatch(/coaOriginal/)
      expect(rules.match(/\^coaOriginal:\[A-Za-z0-9\]\{1,64\}\$/g)).toHaveLength(1)
    })
  })

  describe('F18a — isValidProcessDocumentCreate (D1-D5, AD-1)', () => {
    it('hasOnly contem os 15 campos (13 do D1 + poNumber do AD-1 + alsoPackingList)', () => {
      const match = rules.match(/function\s+isValidProcessDocumentCreate\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      const fields = [
        'type', 'slotKey', 'itemId', 'containerId', 'description', 'name',
        'mimeType', 'size', 'storagePath', 'uploadedAt', 'uploadedById',
        'uploadedByName', 'uploadedByRole', 'poNumber', 'alsoPackingList',
      ]
      for (const field of fields) {
        expect(body, `campo ${field} nao esta em isValidProcessDocumentCreate`).toMatch(
          new RegExp(`['"]${field}['"]`)
        )
      }
    })

    it('AD-1: slotKey de invoice/packingList no CONSOLIDADO usa poNumber', () => {
      const match = rules.match(/function\s+isValidProcessDocumentSlotKey\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/poNumber/)
      expect(match[1]).toMatch(/CONSOLIDADO/)
    })

    it('containerWash so em FCL/CONSOLIDADO', () => {
      const match = rules.match(/function\s+isValidProcessDocumentCreate\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/\[\s*['"]FCL['"]\s*,\s*['"]CONSOLIDADO['"]\s*\]/)
    })
  })

  describe('guardas de seguranca', () => {
    it('match /userCredentials/{uid} tem allow read, write: if false', () => {
      const re = /match\s+\/userCredentials\/\{uid\}\s*\{[\s\S]*?allow\s+read,\s*write:\s*if\s+false\s*;?/
      expect(rules).toMatch(re)
    })

    it('existe catch-all match /{document=**} com allow false', () => {
      const re = /match\s+\/\{document=\*\*\}\s*\{[\s\S]*?allow\s+read,\s*write:\s*if\s+false\s*;?/
      expect(rules).toMatch(re)
    })

    it('isAdmin() exige isApprovedUser() E role admin', () => {
      const match = rules.match(/function\s+isAdmin\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/isApprovedUser\s*\(\s*\)/)
      expect(match[1]).toMatch(/['"]admin['"]/)
    })

    it('isLogistics() exige isApprovedUser() E role logistica', () => {
      const match = rules.match(/function\s+isLogistics\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/isApprovedUser\s*\(\s*\)/)
      expect(match[1]).toMatch(/['"]logistica['"]/)
    })

    it('isDocumentReader() exige isApprovedUser() E a lista exata [tecnico, faturamento]', () => {
      const match = rules.match(/function\s+isDocumentReader\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/isApprovedUser\s*\(\s*\)/)
      expect(match[1]).toMatch(/myRole\s*\(\s*\)\s+in\s+\[\s*'tecnico'\s*,\s*'faturamento'\s*\]/)
    })

    it('isDocumentReaderType(type) libera exatamente [cargoReport, coaOriginal]', () => {
      const match = rules.match(/function\s+isDocumentReaderType\s*\(\s*type\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/type\s+in\s+\[\s*'cargoReport'\s*,\s*'coaOriginal'\s*\]/)
    })

    it('as listas literais das rules sao iguais a DOCUMENT_READER_ROLES/DOCUMENT_READER_TYPES do backend', () => {
      const parseList = (source) => [...source.matchAll(/'([^']+)'/g)].map((m) => m[1])
      const roles = rules.match(/function\s+isDocumentReader\s*\(\s*\)\s*\{[\s\S]*?myRole\s*\(\s*\)\s+in\s+\[([^\]]*)\]/)
      const types = rules.match(/function\s+isDocumentReaderType\s*\(\s*type\s*\)\s*\{[\s\S]*?type\s+in\s+\[([^\]]*)\]/)
      expect(roles).not.toBeNull()
      expect(types).not.toBeNull()
      expect(parseList(roles[1])).toEqual(DOCUMENT_READER_ROLES)
      expect(parseList(types[1])).toEqual(DOCUMENT_READER_TYPES)
    })

    it('perfis leitores nao entram em nenhum ramo de escrita de documents', () => {
      const match = rules.match(/match\s+\/documents\/\{documentId\}\s*\{([\s\S]*?)\n\s{6}\}/)
      expect(match).not.toBeNull()
      const withoutRead = match[1].replace(/allow\s+read:[^;]*;/, '')
      expect(withoutRead).toMatch(/allow\s+create:/)
      expect(withoutRead).not.toMatch(/isDocumentReader/)
    })

    it('coaOriginal e valido em type, slotKey (1 slot por arquivo: coaOriginal:<id>, sem o slot fixo legado) e storagePath de documents', () => {
      const slotFn = rules.match(/function\s+isValidProcessDocumentSlotKey\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(slotFn).not.toBeNull()
      expect(slotFn[1]).toMatch(
        /request\.resource\.data\.type\s*==\s*'coaOriginal'\s*&&\s*request\.resource\.data\.slotKey\.matches\(\s*'\^coaOriginal:\[A-Za-z0-9\]\{1,64\}\$'\s*\)/
      )
      // O slot fixo legado nao e mais aceito no create (aba antiga: "sem permissao", sem rotacionar COA).
      expect(rules).not.toMatch(/slotKey\s*==\s*'coaOriginal'/)
      expect(rules).toMatch(/request\.resource\.data\.type\s+in\s*\[[^\]]*'coaOriginal'[^\]]*\]/)
      expect(rules).toMatch(/request\.resource\.data\.type\s*==\s*'cargoReport'\s*\|\|\s*request\.resource\.data\.type\s*==\s*'coaOriginal'/)
    })

    it('coaReads: leitura so admin e nenhuma escrita de cliente (resultado gravado so pela function readProcessCoa)', () => {
      const match = rules.match(/match\s+\/coaReads\/\{documentId\}\s*\{([\s\S]*?)\n\s{6}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/allow\s+read:\s*if\s+isAdmin\s*\(\s*\)\s*;/)
      expect(match[1]).toMatch(/allow\s+create,\s*update,\s*delete:\s*if\s+false\s*;/)
      expect(match[1]).not.toMatch(/isLogistics|isDocumentReader/)
      expect(rules).toMatch(/match\s+\/processes\/\{processId\}\s*\{[\s\S]*match\s+\/coaReads\/\{documentId\}\s*\{/)
      expect((rules.match(/match\s+\/coaReads\//g) ?? []).length).toBe(1)
    })
  })

  describe('Sprint 5.1 — endurecimento de users/{uid}', () => {
    it('declara isAdminUserFieldsUpdate restringindo os 6 campos', () => {
      // Funcao existe e cita os campos esperados.
      const match = rules.match(/function\s+isAdminUserFieldsUpdate\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      for (const field of ['role', 'status', 'statusTone', 'updatedAt', 'updatedById', 'updatedByName']) {
        expect(body, `campo ${field} nao esta em isAdminUserFieldsUpdate`).toMatch(new RegExp(`['"]${field}['"]`))
      }
      // Tem que ser hasOnly (whitelist), nao hasAny.
      expect(body).toMatch(/hasOnly/)
    })

    it('match /users/{uid} update exige isAdminUserFieldsUpdate E updatedById/Name para admin', () => {
      const block = rules.match(/match\s+\/users\/\{uid\}\s*\{([\s\S]*?)\n\s{2}\}/)
      expect(block).not.toBeNull()
      const body = block[1]
      // Self update (isAllowedSelfUserUpdate) continua permitido.
      expect(body).toMatch(/isAllowedSelfUserUpdate\s*\(\s*uid\s*\)/)
      // Admin update restrito a 6 campos.
      expect(body).toMatch(/isAdminUserFieldsUpdate\s*\(\s*\)/)
      // updatedById == request.auth.uid (assinatura do callable).
      expect(body).toMatch(/updatedById\s*==\s*request\.auth\.uid/)
      // updatedByName == myName() (apenas display, mas obrigatorio).
      expect(body).toMatch(/updatedByName\s*==\s*myName\s*\(\s*\)/)
    })
  })

  describe('F17.1a — status derivado (D-F, D-A)', () => {
    it('isPreCollectionStatus contem o legado "Aguardando agendamento"', () => {
      const match = rules.match(/function\s+isPreCollectionStatus\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/['"]Aguardando agendamento['"]/)
    })

    // F17.4a (D-3): 'Aguardando liberação no Terminal' saiu da lista do app
    // e entrou como pre-coleta na rule.
    it('isPreCollectionStatus contem "Aguardando liberação no Terminal" (F17.4a)', () => {
      const match = rules.match(/function\s+isPreCollectionStatus\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/['"]Aguardando liberação no Terminal['"]/)
    })

    it('isLogisticsCollectionStatusUpdate usa hasOnly com processStatus/cargoReceivedAt e allowlist de valor', () => {
      const match = rules.match(
        /function\s+isLogisticsCollectionStatusUpdate\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{4}\}/
      )
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/hasOnly/)
      expect(body).toMatch(/['"]processStatus['"]/)
      expect(body).toMatch(/['"]cargoReceivedAt['"]/)
      expect(body).toMatch(/\[\s*['"]Coleta Agendada['"]\s*,\s*['"]Carga recebida['"]\s*\]/)
    })
  })

  describe('F17.2a — identificacao/carga por modal/embarque e transito (D-10)', () => {
    it('isAdminProcessFields contem os 22 campos novos', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      const newFields = [
        'supplierName', 'originLocation', 'incoterm', 'forwarderName',
        'unNumber', 'imoClass', 'shippedAt', 'vesselName', 'voyage',
        'flightNumber', 'masterBl', 'houseBl', 'mawb', 'hawb',
        'transshipmentPort', 'dangerousGoods', 'transshipment',
        'grossWeightKg', 'volumeM3', 'chargeableWeightKg',
        'packagesQuantity', 'containers',
      ]
      for (const field of newFields) {
        expect(body, `campo ${field} nao esta em isAdminProcessFields`).toMatch(
          new RegExp(`['"]${field}['"]`)
        )
      }
    })

    it('isAdminProcessFields contem vesselImo e guarda o formato (string, 7 digitos ou vazio)', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/['"]vesselImo['"]/)
      expect(body).toMatch(/vesselImo\s+is\s+string/)
      expect(body).toMatch(/vesselImo\.matches\(/)
    })

    it('isAdminProcessFields guarda o shape de containers (list, size <= 40)', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/containers\s+is\s+list/)
      expect(body).toMatch(/containers\.size\(\)\s*<=\s*40/)
    })
  })

  describe('F17.2d-1 — ETD do transbordo (D-8)', () => {
    it('isAdminProcessFields contem transshipmentEtd', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/['"]transshipmentEtd['"]/)
    })
  })

  describe('LCL com DTA — porto de atracacao (berthPort)', () => {
    it('isAdminProcessFields contem berthPort', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      expect(match[1]).toMatch(/['"]berthPort['"]/)
    })
  })

  describe('F17.2b — anuencias licenses[] (D-12)', () => {
    it('isAdminProcessFields contem "licenses"', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/['"]licenses['"]/)
    })

    it('isAdminProcessFields guarda o shape de licenses (list, size <= 10)', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/licenses\s+is\s+list/)
      expect(body).toMatch(/licenses\.size\(\)\s*<=\s*10/)
    })

    it('mapaStatus/mapaInspectionScheduledAt AINDA presentes (compat de 1 release)', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/['"]mapaStatus['"]/)
      expect(body).toMatch(/['"]mapaInspectionScheduledAt['"]/)
    })
  })

  describe('F17.2c - purchaseOrders (D-8)', () => {
    it('isAdminProcessFields contem "purchaseOrders"', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/['"]purchaseOrders['"]/)
    })

    it('isAdminProcessFields guarda o shape de purchaseOrders (list, size <= 50)', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/purchaseOrders\s+is\s+list/)
      expect(body).toMatch(/purchaseOrders\.size\(\)\s*<=\s*50/)
    })
  })

  describe('F17.3a — chegada com data/CE/free time/presenca de carga (D-9)', () => {
    it('isAdminProcessFields contem as 9 chaves novas', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      const newFields = [
        'berthedAt', 'arrivedAt', 'ceMercante', 'ceHouse', 'terminalName',
        'freeTimeDays', 'demurrageDailyRateUsd', 'cargoPresenceInformedAt',
        'migratedApproxFields',
      ]
      for (const field of newFields) {
        expect(body, `campo ${field} nao esta em isAdminProcessFields`).toMatch(
          new RegExp(`['"]${field}['"]`)
        )
      }
    })

    it('isAdminProcessFields guarda o shape de migratedApproxFields (list, size <= 10)', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/migratedApproxFields\s+is\s+list/)
      expect(body).toMatch(/migratedApproxFields\.size\(\)\s*<=\s*10/)
    })
  })

  describe('F17.3b — DUIMP completa/conferencia/exigencia (D-9)', () => {
    it('isAdminProcessFields contem as 6 chaves novas', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      const newFields = [
        'duimpNumber', 'duimpRegisteredAt', 'parameterizedAt',
        'customsInspectionScheduledAt', 'customsRequirement',
        'customsRequirementNotes',
      ]
      for (const field of newFields) {
        expect(body, `campo ${field} nao esta em isAdminProcessFields`).toMatch(
          new RegExp(`['"]${field}['"]`)
        )
      }
    })
  })

  describe('F17.4b — divergencia no recebimento (B-3)', () => {
    it('isAdminProcessFields contem as 3 chaves novas e chama isValidReceiptDivergence()', () => {
      const match = rules.match(/function\s+isAdminProcessFields\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      const newFields = ['receiptDivergence', 'receiptDivergenceType', 'receiptDivergenceNotes']
      for (const field of newFields) {
        expect(body, `campo ${field} nao esta em isAdminProcessFields`).toMatch(
          new RegExp(`['"]${field}['"]`)
        )
      }
      expect(body).toMatch(/isValidReceiptDivergence\(\)/)
    })

    it('isLogisticsCollectionStatusUpdate contem as 3 chaves novas e chama isValidReceiptDivergence()', () => {
      const match = rules.match(
        /function\s+isLogisticsCollectionStatusUpdate\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/
      )
      expect(match).not.toBeNull()
      const body = match[1]
      const newFields = ['receiptDivergence', 'receiptDivergenceType', 'receiptDivergenceNotes']
      for (const field of newFields) {
        expect(body, `campo ${field} nao esta em isLogisticsCollectionStatusUpdate`).toMatch(
          new RegExp(`['"]${field}['"]`)
        )
      }
      expect(body).toMatch(/isValidReceiptDivergence\(\)/)
    })

    it('isLogisticsCollectionStatusUpdate NAO contem "containers"', () => {
      const match = rules.match(
        /function\s+isLogisticsCollectionStatusUpdate\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/
      )
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).not.toMatch(/['"]containers['"]/)
    })

    it('isValidReceiptDivergence valida o vocabulario fechado e o teto de notas', () => {
      const match = rules.match(/function\s+isValidReceiptDivergence\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/\[\s*['"]{2},\s*['"]Avaria['"],\s*['"]Falta['"],\s*['"]Sobra['"],\s*['"]Lote['"]\s*\]/)
      expect(body).toMatch(/size\(\)\s*<=\s*2000/)
    })

    it('isLogisticsCollectionStatusUpdate contem "postReceiptImages" com guarda de shape/tamanho', () => {
      const match = rules.match(
        /function\s+isLogisticsCollectionStatusUpdate\s*\(\s*\)\s*\{([\s\S]*?)\n\s{4}\}/
      )
      expect(match).not.toBeNull()
      const body = match[1]
      expect(body).toMatch(/['"]postReceiptImages['"]/)
      expect(body).toMatch(/postReceiptImages\s+is\s+list/)
      expect(body).toMatch(/postReceiptImages\.size\(\)\s*<=\s*10/)
    })
  })

  describe('F18b-1 — documentIndex (B1)', () => {
    it('firestore.rules NAO contem "documentIndex" (gravado SO pelo trigger, nunca pelo cliente)', () => {
      expect(rules).not.toMatch(/documentIndex/)
    })
  })

  describe('PR 3 — referência do ERP (erpSnapshots / erpProcessHints)', () => {
    const readFunction = (name) => {
      const match = rules.match(new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `function ${name} nao encontrada`).not.toBeNull()
      return match[1]
    }
    const readMatch = (collection) => {
      const match = rules.match(new RegExp(`match\\s+/${collection}/\\{[a-zA-Z]+\\}\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `match /${collection} nao encontrado`).not.toBeNull()
      return match[1]
    }

    it('erpSnapshots: read so isAdmin(), update so no latest e delete: if false', () => {
      const body = readMatch('erpSnapshots')
      expect(body).toMatch(/allow\s+read:\s*if\s+isAdmin\s*\(\s*\)\s*;/)
      expect(body).toMatch(
        /allow\s+update:\s*if\s+isAdmin\s*\(\s*\)\s*&&\s*snapshotId\s*==\s*'latest'\s*&&\s*isValidErpLatestPointer\s*\(\s*\)/
      )
      expect(body).toMatch(/allow\s+delete:\s*if\s+false\s*;/)
    })

    it('erpProcessHints: read so isAdmin(), teto de 128 no id e delete: if false', () => {
      const body = readMatch('erpProcessHints')
      expect(body).toMatch(/allow\s+read:\s*if\s+isAdmin\s*\(\s*\)\s*;/)
      expect(body).toMatch(
        /allow\s+create,\s*update:\s*if\s+isAdmin\s*\(\s*\)\s*&&\s*processId\.size\(\)\s*<=\s*128\s*&&\s*isValidErpProcessHint\s*\(\s*\)/
      )
      expect(body).toMatch(/allow\s+delete:\s*if\s+false\s*;/)
    })

    it('isValidErpProcessHint: hasOnly das 5 chaves, tetos de 300 itens e 100 pedidos, transport e vessel fechados', () => {
      const body = readFunction('isValidErpProcessHint')
      expect(body).toMatch(
        /keys\(\)\.hasOnly\(\[\s*'snapshotId',\s*'savedAt',\s*'savedById',\s*'matchRule',\s*'shipment',?\s*\]\)/
      )
      expect(body).toMatch(/shipment\.items\.size\(\)\s*<=\s*300/)
      expect(body).toMatch(/shipment\.orders\.size\(\)\s*<=\s*100/)
      expect(body).toMatch(/shipment\.transport\.keys\(\)\.hasOnly\(/)
      expect(body).toMatch(/shipment\.transport\.vessel\.keys\(\)\.hasOnly\(\['name',\s*'raw',\s*'voyage'\]\)/)
    })

    it('isValidErpLatestPointer: hasOnly/hasAll das 6 chaves (com hints inteiro >= 0, contra importacoes concorrentes)', () => {
      const body = readFunction('isValidErpLatestPointer')
      const keys = String.raw`'snapshotId',\s*'updatedAt',\s*'updatedById',\s*'updatedByName',\s*'fileName',\s*'hints',?`
      expect(body).toMatch(new RegExp(String.raw`keys\(\)\.hasOnly\(\[\s*${keys}\s*\]\)`))
      expect(body).toMatch(new RegExp(String.raw`keys\(\)\.hasAll\(\[\s*${keys}\s*\]\)`))
      expect(body).toMatch(/request\.resource\.data\.hints\s+is\s+int/)
      expect(body).toMatch(/request\.resource\.data\.hints\s*>=\s*0/)
    })

    it('isValidErpLatestPointer usa existsAfter apontando para o meta do snapshot', () => {
      const body = readFunction('isValidErpLatestPointer')
      expect(body).toMatch(
        /existsAfter\(\s*\/databases\/\$\(database\)\/documents\/erpSnapshots\/\$\(request\.resource\.data\.snapshotId\)\s*\)/
      )
    })

    it('todo allow dentro dos 2 match novos e "if false" ou comeca com "if isAdmin()"', () => {
      for (const collection of ['erpSnapshots', 'erpProcessHints']) {
        const body = readMatch(collection)
        // Cada `allow` termina em ';' (as condicoes podem quebrar linha).
        const conditions = [...body.matchAll(/allow\s+[a-z, ]+:\s*if\s+([^;]*);/g)].map((match) =>
          match[1].replace(/\s+/g, ' ').trim()
        )
        expect(conditions.length, collection).toBeGreaterThanOrEqual(3)
        for (const condition of conditions) {
          expect(condition === 'false' || condition.startsWith('isAdmin()'), `${collection}: ${condition}`).toBe(true)
        }
      }
    })
  })

  describe('Leitura da FUP pelo Hub — erpFupSync / erpFupItems / erpFupFinance / erpFupPlanilha (só admin, escrita só Admin SDK)', () => {
    const FUP_COLLECTIONS = ['erpFupSync', 'erpFupItems', 'erpFupFinance', 'erpFupPlanilha']
    const readMatch = (collection) => {
      const match = rules.match(new RegExp(`match\\s+/${collection}/\\{[a-zA-Z]+\\}\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `match /${collection} nao encontrado`).not.toBeNull()
      return match[1]
    }
    const conditionsOf = (body) =>
      [...body.matchAll(/allow\s+([a-z, ]+):\s*if\s+([^;]*);/g)].map((match) => ({
        methods: match[1].replace(/\s+/g, ''),
        condition: match[2].replace(/\s+/g, ' ').trim(),
      }))

    for (const collection of FUP_COLLECTIONS) {
      it(`${collection}: read so isAdmin() e create/update/delete: if false`, () => {
        const conditions = conditionsOf(readMatch(collection))
        expect(conditions).toEqual([
          { methods: 'read', condition: 'isAdmin()' },
          { methods: 'create,update,delete', condition: 'false' },
        ])
      })

      it(`${collection}: sem allow permissivo de escrita (nem "if true", nem get()/exists())`, () => {
        const body = readMatch(collection).replace(/\/\/[^\n]*/g, '')
        expect(body).not.toMatch(/allow\s+write\b/)
        expect(body).not.toMatch(/\bif\s+true\b/)
        expect(body).not.toMatch(/\bget\s*\(|\bexists\s*\(/)
      })
    }

    it('as 4 colecoes nao usam limites numericos (o teste de paridade do ERP conta esses padroes)', () => {
      for (const collection of FUP_COLLECTIONS) {
        expect(readMatch(collection)).not.toMatch(/size\(\)\s*<=|<=\s*\d/)
      }
    })

    it('o financeiro so aparece no comentario e no proprio match (nenhuma outra colecao o referencia)', () => {
      expect((rules.match(/erpFupFinance/g) ?? []).length).toBe(2)
    })

    it('o bloco registra que so o Admin SDK grava e que o financeiro e so admin (L44)', () => {
      const start = rules.indexOf('Leitura da FUP pelo ADMB Hub (Supabase)')
      expect(start).toBeGreaterThan(-1)
      const comment = rules.slice(start, rules.indexOf('match /erpFupSync/'))
      expect(comment).toContain('Admin SDK')
      expect(comment).toContain('L44')
    })
  })

  describe('Integração Next Shipping — nextShippingSync / nextShippingShipments / nextShippingProposals (só admin, escrita só Admin SDK)', () => {
    const NEXT_COLLECTIONS = ['nextShippingSync', 'nextShippingShipments', 'nextShippingProposals']
    const readMatch = (collection) => {
      const match = rules.match(new RegExp(`match\\s+/${collection}/\\{[a-zA-Z]+\\}\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `match /${collection} nao encontrado`).not.toBeNull()
      return match[1]
    }
    const conditionsOf = (body) =>
      [...body.matchAll(/allow\s+([a-z, ]+):\s*if\s+([^;]*);/g)].map((match) => ({
        methods: match[1].replace(/\s+/g, ''),
        condition: match[2].replace(/\s+/g, ' ').trim(),
      }))

    for (const collection of NEXT_COLLECTIONS) {
      it(`${collection}: read so isAdmin() e create/update/delete: if false`, () => {
        expect(conditionsOf(readMatch(collection))).toEqual([
          { methods: 'read', condition: 'isAdmin()' },
          { methods: 'create,update,delete', condition: 'false' },
        ])
      })

      it(`${collection}: sem allow permissivo de escrita (nem "if true", nem get()/exists())`, () => {
        const body = readMatch(collection).replace(/\/\/[^\n]*/g, '')
        expect(body).not.toMatch(/allow\s+write\b/)
        expect(body).not.toMatch(/\bif\s+true\b/)
        expect(body).not.toMatch(/\bget\s*\(|\bexists\s*\(/)
      })
    }
  })

  describe('Atualizações das integrações — integrationUpdates (só admin, cliente só marca como visto)', () => {
    const readMatch = () => {
      const match = rules.match(/match\s+\/integrationUpdates\/\{[a-zA-Z]+\}\s*\{([\s\S]*?)\n\s{4}\}/)
      expect(match, 'match /integrationUpdates nao encontrado').not.toBeNull()
      return match[1]
    }
    const conditionsOf = (body) =>
      [...body.replace(/\/\/[^\n]*/g, '').matchAll(/allow\s+([a-z, ]+):\s*if\s+([^;]*);/g)].map((match) => ({
        methods: match[1].replace(/\s+/g, ''),
        condition: match[2].replace(/\s+/g, ' ').trim(),
      }))

    it('read so isAdmin() e create/delete: if false', () => {
      const conditions = conditionsOf(readMatch())
      expect(conditions[0]).toEqual({ methods: 'read', condition: 'isAdmin()' })
      expect(conditions[1]).toEqual({ methods: 'create,delete', condition: 'false' })
      expect(conditions).toHaveLength(3)
    })

    it('update: so admin, hasOnly nos 5 campos do visto e as 5 travas (pending, seenUpTo, seenAt, seenById, seenByName)', () => {
      const update = conditionsOf(readMatch())[2]
      expect(update.methods).toBe('update')
      const condition = update.condition
      expect(condition.startsWith('isAdmin()')).toBe(true)
      const list = condition.match(/affectedKeys\(\)\s*\.hasOnly\(\[([^\]]*)\]\)/)
      expect(list, 'hasOnly nao encontrado').not.toBeNull()
      expect([...list[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()).toEqual(
        ['pending', 'seenAt', 'seenById', 'seenByName', 'seenUpTo']
      )
      expect(condition).toContain('request.resource.data.pending == false')
      expect(condition).toContain('request.resource.data.seenUpTo == resource.data.lastAt')
      expect(condition).toContain('request.resource.data.seenAt == request.time')
      expect(condition).toContain('request.resource.data.seenById == request.auth.uid')
      expect(condition).toContain('request.resource.data.seenByName == myName()')
    })

    it('sem allow permissivo (nem "write", nem "if true", nem get()/exists()) e sem limites numericos', () => {
      const body = readMatch().replace(/\/\/[^\n]*/g, '')
      expect(body).not.toMatch(/allow\s+write\b/)
      expect(body).not.toMatch(/\bif\s+true\b/)
      expect(body).not.toMatch(/\bget\s*\(|\bexists\s*\(/)
      expect(body).not.toMatch(/size\(\)\s*<=|<=\s*\d/)
    })

    it('o bloco registra que so o Admin SDK grava e a trava otimista do visto', () => {
      const start = rules.indexOf('Aviso "Atualizacoes" das integracoes')
      expect(start).toBeGreaterThan(-1)
      const comment = rules.slice(start, rules.indexOf('match /integrationUpdates/'))
      expect(comment).toContain('Admin SDK')
      expect(comment).toContain('seenUpTo == lastAt')
    })

    it('as rules das colecoes do ERP nao citam a colecao de atualizacoes', () => {
      for (const collection of ['erpSnapshots', 'erpProcessHints', 'erpFupSync']) {
        const match = rules.match(new RegExp(`match\\s+/${collection}/\\{[a-zA-Z]+\\}\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
        expect(match, `match /${collection} nao encontrado`).not.toBeNull()
        expect(match[1]).not.toMatch(/integrationUpdates/)
      }
    })
  })

  describe('Controle (C1) — controls / controlTariffs (só admin)', () => {
    const readFunction = (name) => {
      const match = rules.match(new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `function ${name} nao encontrada`).not.toBeNull()
      return match[1]
    }
    const readMatch = (collection) => {
      const match = rules.match(new RegExp(`match\\s+/${collection}/\\{[a-zA-Z]+\\}\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `match /${collection} nao encontrado`).not.toBeNull()
      return match[1]
    }
    const parseKeys = (text) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()
    const firstList = (body, method) => {
      const match = body.match(new RegExp(`keys\\(\\)\\.${method}\\(\\[([^\\]]*)\\]\\)`))
      expect(match, `${method} nao encontrado`).not.toBeNull()
      return parseKeys(match[1])
    }

    it('controlTariffs: read so isAdmin(), create/update validados e delete: if false', () => {
      const body = readMatch('controlTariffs')
      expect(body).toMatch(/allow\s+read:\s*if\s+isAdmin\s*\(\s*\)\s*;/)
      expect(body).toMatch(
        /allow\s+create,\s*update:\s*if\s+isAdmin\s*\(\s*\)\s*&&\s*isValidControlTariff\s*\(\s*tariffId\s*\)\s*;/
      )
      expect(body).toMatch(/allow\s+delete:\s*if\s+false\s*;/)
    })

    it('controls: read so isAdmin(), update exige processId != null ou status previsao (historico e somente leitura) e delete: if false', () => {
      const body = readMatch('controls')
      expect(body).toMatch(/allow\s+read:\s*if\s+isAdmin\s*\(\s*\)\s*;/)
      expect(body).toMatch(
        /allow\s+create:\s*if\s+isAdmin\s*\(\s*\)\s*&&\s*isValidControl\s*\(\s*controlId\s*\)\s*;/
      )
      expect(body).toMatch(
        /allow\s+update:\s*if\s+isAdmin\s*\(\s*\)\s*&&\s*\(\s*resource\.data\.processId\s*!=\s*null\s*\|\|\s*resource\.data\.status\s*==\s*'previsao'\s*\)\s*&&\s*isValidControl\s*\(\s*controlId\s*\)\s*;/
      )
      expect(body).toMatch(/allow\s+delete:\s*if\s+false\s*;/)
    })

    it('nenhum perfil alem de admin entra nos 2 blocos (sem isLogistics/isDocumentReader/isApprovedUser sozinhos)', () => {
      for (const collection of ['controlTariffs', 'controls']) {
        const body = readMatch(collection)
        expect(body, collection).not.toMatch(/isLogistics/)
        expect(body, collection).not.toMatch(/isDocumentReader/)
        expect(body, collection).not.toMatch(/isApprovedUser/)
        const conditions = [...body.matchAll(/allow\s+[a-z, ]+:\s*if\s+([^;]*);/g)].map((match) =>
          match[1].replace(/\s+/g, ' ').trim()
        )
        expect(conditions.length, collection).toBe(collection === 'controls' ? 4 : 3)
        for (const condition of conditions) {
          expect(condition === 'false' || condition.startsWith('isAdmin()'), `${collection}: ${condition}`).toBe(true)
        }
      }
    })

    it('os 2 blocos ficam antes do catch-all match /{document=**}', () => {
      const catchAll = rules.indexOf('match /{document=**}')
      expect(catchAll).toBeGreaterThan(-1)
      expect(rules.indexOf('match /controlTariffs/')).toBeLessThan(catchAll)
      expect(rules.indexOf('match /controls/')).toBeLessThan(catchAll)
    })

    it('isValidControlTariff: hasOnly das 9 chaves, hasAll das 8 sem note, trava de revision e id deterministico', () => {
      const body = readFunction('isValidControlTariff')
      const all9 = [
        'schemaVersion', 'revision', 'table', 'validFrom', 'values', 'note',
        'updatedAt', 'updatedById', 'updatedByName',
      ]
      expect(firstList(body, 'hasOnly')).toEqual([...all9].sort())
      expect(firstList(body, 'hasAll')).toEqual(all9.filter((key) => key !== 'note').sort())
      expect(body).toMatch(/request\.resource\.data\.schemaVersion\s*==\s*1/)
      expect(body).toMatch(/revision\s*==\s*\(resource\s*==\s*null\s*\?\s*1\s*:\s*resource\.data\.revision\s*\+\s*1\)/)
      expect(body).toMatch(/tariffId\s*==\s*request\.resource\.data\.table\s*\+\s*'_'\s*\+\s*request\.resource\.data\.validFrom/)
      expect(body).toMatch(/updatedAt\s*==\s*request\.time/)
      expect(body).toMatch(/updatedById\s*==\s*request\.auth\.uid/)
      expect(body).toMatch(/updatedByName\.size\(\)\s*<\s*121/)
      expect(body).toMatch(/isValidControlTariffValues\s*\(\s*\)/)
    })

    it('isValidControl: hasOnly das 26 chaves, hasAll das 13, tetos de lista e autoria', () => {
      const body = readFunction('isValidControl')
      const all26 = [
        'schemaVersion', 'revision', 'processId', 'processRef', 'sheetName', 'status', 'kind',
        'dangerousGoods', 'incoterm', 'pod', 'ptax', 'tariffs', 'items', 'draft', 'packingList',
        'operationalCosts', 'insurance', 'deadlines', 'notes', 'source', 'createdAt',
        'createdById', 'createdByName', 'updatedAt', 'updatedById', 'updatedByName',
      ]
      const required13 = [
        'schemaVersion', 'revision', 'processId', 'processRef', 'status', 'kind', 'items',
        'source', 'createdAt', 'createdById', 'updatedAt', 'updatedById', 'updatedByName',
      ]
      expect(firstList(body, 'hasOnly')).toEqual([...all26].sort())
      expect(firstList(body, 'hasAll')).toEqual([...required13].sort())
      expect(all26).toHaveLength(26)
      expect(required13).toHaveLength(13)
      expect(body).toMatch(/items\.size\(\)\s*<=\s*500/)
      expect(body).toMatch(/packingList\.size\(\)\s*<=\s*200/)
      expect(body).toMatch(/operationalCosts\.size\(\)\s*<=\s*40/)
      expect(body).toMatch(/tariffs\.size\(\)\s*<=\s*10/)
      expect(body).toMatch(/processId\s*==\s*controlId/)
      expect(body).toMatch(/\^hist-\[a-z0-9-\]\{1,120\}\$/)
      expect(body).toMatch(/\^prev-\[a-z0-9-\]\{1,120\}\$/)
      expect(body).toMatch(/notes\.size\(\)\s*<=\s*2000/)
      expect(body).toMatch(/sheetName\.size\(\)\s*<=\s*40/)
      expect(body).toMatch(/dangerousGoods\s+is\s+bool/)
      expect(body).toMatch(/updatedAt\s*==\s*request\.time/)
      expect(body).toMatch(/updatedById\s*==\s*request\.auth\.uid/)
      expect(body).toMatch(/updatedByName\.size\(\)\s*<\s*121/)
      expect(body).toMatch(/createdAt\s*==\s*request\.time/)
      expect(body).toMatch(/createdAt\s*==\s*resource\.data\.createdAt/)
      expect(body).toMatch(/processId\s*==\s*resource\.data\.processId/)
      expect(body).toMatch(/source\s*==\s*resource\.data\.source/)
    })
  })

  describe('Controle FUP (C4) — controlFupPrices (só admin, exceção D-2)', () => {
    const readFunction = (name) => {
      const match = rules.match(new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `function ${name} nao encontrada`).not.toBeNull()
      return match[1]
    }
    const readMatch = (collection) => {
      const match = rules.match(new RegExp(`match\\s+/${collection}/\\{[a-zA-Z]+\\}\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `match /${collection} nao encontrado`).not.toBeNull()
      return match[1]
    }
    const keysOf = (body, method) => {
      const match = body.match(new RegExp(`keys\\(\\)\\.${method}\\(\\[([^\\]]*)\\]\\)`))
      expect(match, `${method} nao encontrado`).not.toBeNull()
      return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()
    }
    const all9 = [
      'schemaVersion', 'revision', 'pedido', 'lines', 'importId', 'fileName',
      'importedAt', 'importedById', 'importedByName',
    ]

    it('read so isAdmin(), create/update validados por isValidControlFupPrice(docId) e delete: if false', () => {
      const body = readMatch('controlFupPrices')
      expect(body).toMatch(/allow\s+read:\s*if\s+isAdmin\s*\(\s*\)\s*;/)
      expect(body).toMatch(
        /allow\s+create,\s*update:\s*if\s+isAdmin\s*\(\s*\)\s*&&\s*isValidControlFupPrice\s*\(\s*docId\s*\)\s*;/
      )
      expect(body).toMatch(/allow\s+delete:\s*if\s+false\s*;/)
    })

    it('nenhum perfil alem de admin entra no bloco (sem isLogistics/isDocumentReader/isApprovedUser)', () => {
      const body = readMatch('controlFupPrices')
      expect(body).not.toMatch(/isLogistics/)
      expect(body).not.toMatch(/isDocumentReader/)
      expect(body).not.toMatch(/isApprovedUser/)
      const conditions = [...body.matchAll(/allow\s+[a-z, ]+:\s*if\s+([^;]*);/g)].map((match) => match[1].replace(/\s+/g, ' ').trim())
      expect(conditions).toHaveLength(3)
      for (const condition of conditions) expect(condition === 'false' || condition.startsWith('isAdmin()'), condition).toBe(true)
    })

    it('o bloco fica antes do catch-all e depois de controls (só acréscimo)', () => {
      const catchAll = rules.indexOf('match /{document=**}')
      expect(rules.indexOf('match /controlFupPrices/')).toBeGreaterThan(rules.indexOf('match /controls/'))
      expect(rules.indexOf('match /controlFupPrices/')).toBeLessThan(catchAll)
      expect(rules.indexOf('function isValidControlFupPrice')).toBeGreaterThan(-1)
    })

    it('isValidControlFupPrice: hasOnly = hasAll nas 9 chaves, trava de revision, id ped-<pedido> e autoria', () => {
      const body = readFunction('isValidControlFupPrice')
      expect(keysOf(body, 'hasOnly')).toEqual([...all9].sort())
      expect(keysOf(body, 'hasAll')).toEqual([...all9].sort())
      expect(all9).toHaveLength(9)
      expect(body).toMatch(/schemaVersion\s*==\s*1/)
      expect(body).toMatch(/revision\s*==\s*\(resource\s*==\s*null\s*\?\s*1\s*:\s*resource\.data\.revision\s*\+\s*1\)/)
      expect(body).toMatch(/docId\.matches\('\^ped-\[0-9\]\{1,12\}\$'\)/)
      expect(body).toMatch(/docId\s*==\s*'ped-'\s*\+\s*request\.resource\.data\.pedido/)
      expect(body).toMatch(/lines\.size\(\)\s*>=\s*1/)
      expect(body).toMatch(/lines\.size\(\)\s*<=\s*100/)
      expect(body).toMatch(/importId\.matches\('\^\[A-Za-z0-9\]\{20\}\$'\)/)
      expect(body).toMatch(/fileName\.size\(\)\s*<\s*256/)
      expect(body).toMatch(/importedAt\s*==\s*request\.time/)
      expect(body).toMatch(/importedById\s*==\s*request\.auth\.uid/)
      expect(body).toMatch(/importedByName\.size\(\)\s*<\s*121/)
    })

    it('a funcao nao usa get()/exists() (cabe em lote de 50 por transacao)', () => {
      const body = readFunction('isValidControlFupPrice').replace(/\/\/[^\n]*/g, '')
      expect(body).not.toMatch(/\bget\s*\(|\bexists\s*\(/)
    })

    it('o comentario do bloco registra a EXCECAO D-2 e a limitacao conhecida', () => {
      const start = rules.indexOf('C4 do Controle: precos do FUP')
      expect(start).toBeGreaterThan(-1)
      const comment = rules.slice(start, rules.indexOf('function isValidControlFupPrice'))
      expect(comment).toContain('EXCECAO D-2')
      expect(comment).toContain('LIMITACAO CONHECIDA')
    })

    it('as rules de outras colecoes do ERP continuam sem a colecao de precos (D-2: o ERP nao ve preco)', () => {
      for (const collection of ['erpSnapshots', 'erpProcessHints']) {
        expect(readMatch(collection)).not.toMatch(/controlFupPrices|isValidControlFupPrice/)
      }
    })
  })

  describe('Controle Lavações (C5) — controlWashes (só admin)', () => {
    const readFunction = (name) => {
      const match = rules.match(new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `function ${name} nao encontrada`).not.toBeNull()
      return match[1]
    }
    const readMatch = (collection) => {
      const match = rules.match(new RegExp(`match\\s+/${collection}/\\{[a-zA-Z]+\\}\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `match /${collection} nao encontrado`).not.toBeNull()
      return match[1]
    }
    const keysOf = (body, method) => {
      const match = body.match(new RegExp(`keys\\(\\)\\.${method}\\(\\[([^\\]]*)\\]\\)`))
      expect(match, `${method} nao encontrado`).not.toBeNull()
      return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()
    }
    const all19 = [
      'schemaVersion', 'revision', 'origin', 'processId', 'containerId', 'processRef', 'unit',
      'returnedAt', 'amountBrl', 'paidAt', 'status', 'notes', 'returnRemoved',
      'createdAt', 'createdById', 'createdByName', 'updatedAt', 'updatedById', 'updatedByName',
    ]
    const required11 = [
      'schemaVersion', 'revision', 'origin', 'processRef', 'unit', 'status',
      'createdAt', 'createdById', 'updatedAt', 'updatedById', 'updatedByName',
    ]

    it('read so isAdmin(), create/update validados por isValidControlWash(washId) e delete so isAdmin() (unica colecao do Controle com delete)', () => {
      const body = readMatch('controlWashes')
      expect(body).toMatch(/allow\s+read:\s*if\s+isAdmin\s*\(\s*\)\s*;/)
      expect(body).toMatch(/allow\s+create,\s*update:\s*if\s+isAdmin\s*\(\s*\)\s*&&\s*isValidControlWash\s*\(\s*washId\s*\)\s*;/)
      expect(body).toMatch(/allow\s+delete:\s*if\s+isAdmin\s*\(\s*\)\s*;/)
      expect(body).not.toMatch(/allow\s+delete:\s*if\s+false/)
    })

    it('nenhum perfil alem de admin entra no bloco (sem isLogistics/isDocumentReader/isApprovedUser)', () => {
      const body = readMatch('controlWashes')
      expect(body).not.toMatch(/isLogistics/)
      expect(body).not.toMatch(/isDocumentReader/)
      expect(body).not.toMatch(/isApprovedUser/)
      const conditions = [...body.matchAll(/allow\s+[a-z, ]+:\s*if\s+([^;]*);/g)].map((match) => match[1].replace(/\s+/g, ' ').trim())
      expect(conditions).toHaveLength(3)
      for (const condition of conditions) expect(condition === 'false' || condition.startsWith('isAdmin()'), condition).toBe(true)
    })

    it('o bloco fica antes do catch-all e depois de controlFupPrices (só acréscimo)', () => {
      const catchAll = rules.indexOf('match /{document=**}')
      expect(rules.indexOf('match /controlWashes/')).toBeGreaterThan(rules.indexOf('match /controlFupPrices/'))
      expect(rules.indexOf('match /controlWashes/')).toBeLessThan(catchAll)
      expect(rules.indexOf('function isValidControlWash')).toBeGreaterThan(-1)
    })

    it('isValidControlWash: hasOnly das 19 chaves, hasAll das 11, trava de revision e autoria', () => {
      const body = readFunction('isValidControlWash')
      expect(all19).toHaveLength(19)
      expect(required11).toHaveLength(11)
      expect(keysOf(body, 'hasOnly')).toEqual([...all19].sort())
      expect(keysOf(body, 'hasAll')).toEqual([...required11].sort())
      expect(body).toMatch(/schemaVersion\s*==\s*1/)
      expect(body).toMatch(/revision\s+is\s+int/)
      expect(body).toMatch(/revision\s*==\s*\(resource\s*==\s*null\s*\?\s*1\s*:\s*resource\.data\.revision\s*\+\s*1\)/)
      expect(body).toMatch(/updatedAt\s*==\s*request\.time/)
      expect(body).toMatch(/updatedById\s*==\s*request\.auth\.uid/)
      expect(body).toMatch(/updatedByName\.size\(\)\s*<\s*121/)
      expect(body).toMatch(/createdAt\s*==\s*request\.time/)
      expect(body).toMatch(/createdById\s*==\s*request\.auth\.uid/)
      expect(body).toMatch(/createdAt\s*==\s*resource\.data\.createdAt/)
      expect(body).toMatch(/createdById\s*==\s*resource\.data\.createdById/)
    })

    it('isValidControlWash: 3 formatos de id, origens, status, datas e tetos', () => {
      const body = readFunction('isValidControlWash')
      expect(body).toMatch(/origin\s+in\s+\['auto',\s*'planilha',\s*'manual'\]/)
      expect(body).toMatch(/washId\s*==\s*request\.resource\.data\.processId\s*\+\s*'__'\s*\+\s*request\.resource\.data\.containerId/)
      expect(body).toMatch(/washId\.size\(\)\s*<\s*201/)
      expect(body).toMatch(/washId\.matches\('\^hist-\[a-z0-9-\]\{1,80\}\$'\)/)
      expect(body).toMatch(/washId\.matches\('\^man-\[A-Za-z0-9\]\{20\}\$'\)/)
      expect(body).toMatch(/processId\.size\(\)\s*<\s*129/)
      expect(body).toMatch(/containerId\.size\(\)\s*<\s*65/)
      expect(body).toMatch(/processRef\.size\(\)\s*<\s*121/)
      expect(body).toMatch(/unit\.size\(\)\s*>=\s*1/)
      expect(body).toMatch(/unit\.size\(\)\s*<\s*21/)
      expect(body).toMatch(/notes\.size\(\)\s*<\s*501/)
      expect(body).toMatch(/amountBrl\s*>=\s*0/)
      expect(body).toMatch(/amountBrl\s*<=\s*1000000/)
      expect(body).toMatch(/returnRemoved\s+is\s+bool/)
      expect(body).toMatch(/createdByName\.size\(\)\s*<\s*121/)
      expect(body).toMatch(/processRef\s+is\s+string/)
      expect(body).toMatch(/amountBrl\s+is\s+number/)
      expect(body).toMatch(/origin\s*==\s*'auto'\s*&&\s*request\.resource\.data\.processId\s+is\s+string\s*&&\s*request\.resource\.data\.containerId\s+is\s+string/)
      const dates = body.match(/\^20\[0-9\]\{2\}-\(0\[1-9\]\|1\[0-2\]\)-\(0\[1-9\]\|\[12\]\[0-9\]\|3\[01\]\)\$/g) ?? []
      expect(dates).toHaveLength(2)
      expect(body).toMatch(/status\s+in\s+\['devolucao-pendente',\s*'isencao-solicitada',\s*'termo-enviado',\s*'nf-recebida',\s*'enviado-pagamento',\s*'pago',\s*'isento',\s*'sem-lavacao'\]/)
    })

    it('origem, processId e containerId sao imutaveis no update', () => {
      const body = readFunction('isValidControlWash')
      expect(body).toMatch(/origin\s*==\s*resource\.data\.origin/)
      expect(body).toMatch(/get\('processId',\s*null\)\s*==\s*resource\.data\.get\('processId',\s*null\)/)
      expect(body).toMatch(/get\('containerId',\s*null\)\s*==\s*resource\.data\.get\('containerId',\s*null\)/)
    })

    it('a funcao nao usa get()/exists() de documento (cabe em lote de 20 por transacao)', () => {
      const body = readFunction('isValidControlWash').replace(/\/\/[^\n]*/g, '').replace(/data\.get\(/g, 'data.value(')
      expect(body).not.toMatch(/\bget\s*\(|\bexists\s*\(/)
    })

    it('os tetos usam a forma < N+1 para nao colidir com as contagens <= N do teste de paridade do ERP', () => {
      const body = readFunction('isValidControlWash')
      expect(body).not.toMatch(/size\(\)\s*<=/)
    })

    it('as rules de outras colecoes do ERP e do Controle nao citam a colecao de lavagens', () => {
      for (const collection of ['erpSnapshots', 'erpProcessHints', 'controls', 'controlTariffs', 'controlFupPrices']) {
        expect(readMatch(collection)).not.toMatch(/controlWashes|isValidControlWash/)
      }
    })
  })
  describe('Controle Histórico (C9) — controlHistory (só admin, só acréscimo)', () => {
    const readFunction = (name) => {
      const match = rules.match(new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `function ${name} nao encontrada`).not.toBeNull()
      return match[1]
    }
    const readMatch = (collection) => {
      const match = rules.match(new RegExp(`match\\s+/${collection}/\\{[a-zA-Z]+\\}\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
      expect(match, `match /${collection} nao encontrado`).not.toBeNull()
      return match[1]
    }
    const keysOf = (body, method) => {
      const match = body.match(new RegExp(`keys\\(\\)\\.${method}\\(\\[([^\\]]*)\\]\\)`))
      expect(match, `${method} nao encontrado`).not.toBeNull()
      return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()
    }
    const all12 = ['schemaVersion', 'controlId', 'revision', 'kind', 'auto', 'event', 'summary', 'changes', 'truncated', 'actorId', 'actorName', 'at']
    const required10 = ['schemaVersion', 'controlId', 'revision', 'kind', 'auto', 'summary', 'changes', 'truncated', 'actorId', 'at']

    it('read so isAdmin(), create validado por isValidControlHistory(historyId) e update/delete: if false (só acréscimo)', () => {
      const body = readMatch('controlHistory')
      expect(body).toMatch(/allow\s+read:\s*if\s+isAdmin\s*\(\s*\)\s*;/)
      expect(body).toMatch(/allow\s+create:\s*if\s+isAdmin\s*\(\s*\)\s*&&\s*isValidControlHistory\s*\(\s*historyId\s*\)\s*;/)
      expect(body).toMatch(/allow\s+update,\s*delete:\s*if\s+false\s*;/)
    })

    it('nenhum perfil além de admin entra no bloco (sem isLogistics/isDocumentReader/isApprovedUser)', () => {
      const body = readMatch('controlHistory')
      expect(body).not.toMatch(/isLogistics|isDocumentReader|isApprovedUser/)
      const conditions = [...body.matchAll(/allow\s+[a-z, ]+:\s*if\s+([^;]*);/g)].map((match) => match[1].replace(/\s+/g, ' ').trim())
      expect(conditions).toHaveLength(3)
      for (const condition of conditions) expect(condition === 'false' || condition.startsWith('isAdmin()'), condition).toBe(true)
      expect(body).not.toMatch(/allow\s+(write|update|delete)[^;]*if\s+(?!false)/)
    })

    it('o bloco fica antes do catch-all e depois de controlWashes (só acréscimo)', () => {
      const catchAll = rules.indexOf('match /{document=**}')
      expect(rules.indexOf('match /controlHistory/')).toBeGreaterThan(rules.indexOf('match /controlWashes/'))
      expect(rules.indexOf('match /controlHistory/')).toBeLessThan(catchAll)
      expect(rules.indexOf('function isValidControlHistory')).toBeGreaterThan(rules.indexOf('match /controlWashes/'))
    })

    it('isValidControlHistory: hasOnly das 12 chaves e hasAll das 10 (event e actorName opcionais)', () => {
      const body = readFunction('isValidControlHistory')
      expect(all12).toHaveLength(12)
      expect(required10).toHaveLength(10)
      expect(keysOf(body, 'hasOnly')).toEqual([...all12].sort())
      expect(keysOf(body, 'hasAll')).toEqual([...required10].sort())
    })

    it('isValidControlHistory: id controlId__r<revisão>, tipos, tetos e autoria', () => {
      const body = readFunction('isValidControlHistory')
      expect(body).toMatch(/schemaVersion\s*==\s*1/)
      expect(body).toMatch(/historyId\s*==\s*request\.resource\.data\.controlId\s*\+\s*'__r'\s*\+\s*string\(request\.resource\.data\.revision\)/)
      expect(body).toMatch(/revision\s+is\s+int/)
      expect(body).toMatch(/revision\s*>=\s*1/)
      expect(body).toMatch(/kind\s+in\s+\['criacao',\s*'importacao',\s*'valores',\s*'cambio',\s*'packing',\s*'draft',\s*'prazos',\s*'vinculo'\]/)
      expect(body).toMatch(/auto\s+is\s+bool/)
      expect(body).toMatch(/truncated\s+is\s+bool/)
      expect(body).toMatch(/controlId\.size\(\)\s*>=\s*1/)
      expect(body).toMatch(/controlId\.size\(\)\s*<=\s*128/)
      expect(body).toMatch(/event\.size\(\)\s*<=\s*40/)
      expect(body).toMatch(/summary\.size\(\)\s*>=\s*1/)
      expect(body).toMatch(/summary\.size\(\)\s*<=\s*300/)
      expect(body).toMatch(/changes\s+is\s+list/)
      expect(body).toMatch(/changes\.size\(\)\s*<=\s*30/)
      expect(body).toMatch(/actorName\.size\(\)\s*<=\s*120/)
      expect(body).toMatch(/actorId\s*==\s*request\.auth\.uid/)
      expect(body).toMatch(/at\s*==\s*request\.time/)
    })

    it('o registro só vale junto com o controle: getAfter confere a revisão gravada (1 acesso por registro)', () => {
      const body = readFunction('isValidControlHistory').replace(/\/\/[^\n]*/g, '')
      expect(body).toMatch(/getAfter\(\/databases\/\$\(database\)\/documents\/controls\/\$\(request\.resource\.data\.controlId\)\)\.data\.revision\s*==\s*request\.resource\.data\.revision/)
      expect((body.match(/\bgetAfter\s*\(/g) ?? []).length).toBe(1)
      expect(body).not.toMatch(/\bget\s*\(|\bexists\s*\(/)
    })

    it('as outras coleções do Controle não citam o histórico', () => {
      for (const collection of ['controls', 'controlTariffs', 'controlFupPrices', 'controlWashes']) {
        expect(readMatch(collection)).not.toMatch(/controlHistory|isValidControlHistory/)
      }
    })

    it('a coleção só recebe acréscimo: nenhuma outra regra de create/update/delete a menciona', () => {
      expect(rules.match(/controlHistory/g).length).toBeGreaterThan(0)
      expect(rules.match(/match\s+\/controlHistory\//g)).toHaveLength(1)
    })
  })
})
