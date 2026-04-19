import { LightningElement, track, wire } from 'lwc';
import { NavigationMixin }  from 'lightning/navigation';
import { ShowToastEvent }   from 'lightning/platformShowToastEvent';
import getProducts from '@salesforce/apex/ProductMigrationController.getProducts';
import getDiff     from '@salesforce/apex/ProductMigrationController.getDiff';
import migrate     from '@salesforce/apex/ProductMigrationController.migrate';

const COLUMNS = [
    { label: 'Produto', fieldName: 'Name',        type: 'text', sortable: true },
    { label: 'Código',  fieldName: 'ProductCode',  type: 'text', sortable: true },
    { label: 'Família', fieldName: 'Family',       type: 'text', sortable: true },
    { label: 'Status',  fieldName: 'statusLabel',  type: 'text', sortable: true },
    { label: 'Existe em PROD', fieldName: 'Migrado__c', type: 'boolean' },
];

export default class ProductMigrationWizard extends NavigationMixin(LightningElement) {

    // ── State ─────────────────────────────────────────────
    @track currentStep      = '1';
    @track searchTerm       = '';
    @track selectedIds      = [];
    @track selectedRows     = [];
    @track diffResults      = [];
    @track activeTabIndex   = 0;
    @track isDiffLoading    = false;
    @track hasDiffError     = false;
    @track diffErrorMessage = '';
    @track isMigrating      = false;
    @track migrateResult    = null;

    columns = COLUMNS;

    @wire(getProducts)
    wiredProducts;

    // ── Step getters ──────────────────────────────────────
    get isStep1() { return this.currentStep === '1'; }
    get isStep2() { return this.currentStep === '2'; }
    get isStep3() { return this.currentStep === '3'; }
    get isStep4() { return this.currentStep === '4'; }

    get pageSubtitle() {
        const subtitles = {
            '1': 'Selecione os produtos que deseja migrar de Homologação para Produção',
            '2': 'Revise as diferenças antes de migrar',
            '3': 'Confirme os produtos antes de migrar para Produção',
        };
        return subtitles[this.currentStep] || '';
    }

    // ── Step 1 getters ────────────────────────────────────
    get isLoading() {
        return !this.wiredProducts.data && !this.wiredProducts.error;
    }

    get hasError() {
        return !!this.wiredProducts.error;
    }

    get filteredProducts() {
        if (!this.wiredProducts.data) return [];
        const term = this.searchTerm.toLowerCase();
        return this.wiredProducts.data
            .filter(p => !term || p.Name.toLowerCase().includes(term))
            .map(p => ({ ...p, statusLabel: p.IsActive ? 'Ativo' : 'Inativo' }));
    }

    get isEmpty() {
        return !this.isLoading && !this.hasError && this.filteredProducts.length === 0;
    }

    get selectedCount()  { return this.selectedIds.length; }
    get hasSelection()   { return this.selectedIds.length > 0; }
    get isNextDisabled() { return this.selectedIds.length === 0; }

    // ── Step 3 getters ────────────────────────────────────
    get step3Summary() {
        return this.diffResults.filter(r => r.status !== 'EQUAL').map(r => ({
            productCode:  r.productCode,
            productName:  r.productName,
            status:       r.status,
            badgeLabel:   r.status === 'NEW' ? 'Novo' : 'Alterado',
            badgeClass:   r.status === 'NEW' ? 'badge-new' : 'badge-changed',
            changesText:  this._buildChangesText(r),
        }));
    }

    _buildChangesText(result) {
        if (result.status === 'NEW') return 'Produto novo em PROD';
        const fieldCount = result.fields ? result.fields.length : 0;
        const relCount   = (result.relatedObjects || []).reduce((sum, rel) => sum + (rel.fields ? rel.fields.length : 0), 0);
        let text = `${fieldCount} campo${fieldCount !== 1 ? 's' : ''}`;
        if (relCount > 0) text += ` · ${relCount} relacionado${relCount !== 1 ? 's' : ''}`;
        return text;
    }

    // ── Step 2 getters ────────────────────────────────────
    get activeDiffResult() {
        return this.diffResults[this.activeTabIndex] || null;
    }

    get summaryChanged() {
        const n = this.diffResults.filter(r => r.status === 'CHANGED').length;
        return `${n} com diferenças`;
    }

    get summaryNew() {
        const n = this.diffResults.filter(r => r.status === 'NEW').length;
        return `${n} novo${n !== 1 ? 's' : ''} em PROD`;
    }

    // ── Step 1 handlers ───────────────────────────────────
    handleSearch(event) {
        this.searchTerm = event.target.value;
    }

    handleRowSelection(event) {
        this.selectedRows = event.detail.selectedRows;
        this.selectedIds  = this.selectedRows.map(r => r.Id);
    }

    async handleStep1Next() {
        this.currentStep   = '2';
        this.isDiffLoading = true;
        this.hasDiffError  = false;
        this.activeTabIndex = 0;

        try {
            const productCodes = this.selectedRows.map(r => r.ProductCode);
            const raw          = await getDiff({ productCodes });
            this.diffResults   = this.processDiffResults(raw);
        } catch (error) {
            this.hasDiffError     = true;
            this.diffErrorMessage = error.body?.message || 'Erro ao conectar com Produção.';
        } finally {
            this.isDiffLoading = false;
        }
    }

    // ── Step 2 handlers ───────────────────────────────────
    handleTabClick(event) {
        this.activeTabIndex = parseInt(event.currentTarget.dataset.index, 10);
    }

    handleBack() {
        if (this.currentStep === '3') {
            this.currentStep = '2';
        } else {
            this.currentStep = '1';
            this.diffResults = [];
        }
    }

    handleStep2Next() {
        this.currentStep = '3';
    }

    // ── Step 3 handlers ───────────────────────────────────
    async handleStep3Next() {
        this.isMigrating = true;
        try {
            const productCodes   = this.diffResults
                .filter(r => r.status !== 'EQUAL')
                .map(r => r.productCode);
            this.migrateResult   = await migrate({ productCodes });
            this.currentStep     = '4';
        } catch (error) {
            // surface error on step 3 so user can retry
            this.dispatchEvent(new ShowToastEvent({
                title:   'Erro na migração',
                message: error.body?.message || 'Erro inesperado. Tente novamente.',
                variant: 'error',
            }));
        } finally {
            this.isMigrating = false;
        }
    }

    // ── Shared ────────────────────────────────────────────
    handleCancel() {
        this[NavigationMixin.Navigate]({
            type: 'standard__navItemPage',
            attributes: { apiName: 'Home' },
        });
    }

    // ── Diff processing ───────────────────────────────────
    processDiffResults(raw) {
        return raw.map((result, index) => ({
            ...result,
            isNew:       result.status === 'NEW',
            tabClass:    this.buildTabClass(result.status, index === 0),
            dotClass:    this.buildDotClass(result.status),
            badgeLabel:  this.buildBadgeLabel(result),
            badgeClass:  result.status === 'NEW' ? 'badge-new' : 'badge-changed',
            hasRelated:  (result.relatedObjects || []).length > 0,
            relatedObjects: (result.relatedObjects || []).map(rel => ({
                ...rel,
                sectionLabel: rel.objectLabel,
                fields: rel.fields
                    .filter(f => f.status !== 'EQUAL')
                    .map(f => this.processField(f)),
            })),
            fields: result.fields.map(f => this.processField(f)),
        }));
    }

    processField(field) {
        return {
            ...field,
            rowClass:    field.status === 'NEW' ? 'row-new' : 'row-changed',
            prodDisplay: field.prodValue != null ? field.prodValue : 'Não existe',
        };
    }

    buildTabClass(status, isActive) {
        const active = isActive ? ' slds-is-active' : '';
        return `slds-tabs_default__item${active}`;
    }

    buildDotClass(status) {
        const color = status === 'NEW' ? 'new' : 'changed';
        return `tab-dot tab-dot_${color}`;
    }

    buildBadgeLabel(result) {
        if (result.status === 'NEW')     return 'Novo';
        if (result.status === 'EQUAL')   return 'Sem diferenças';
        return `${result.fields.length} dif.`;
    }
}
