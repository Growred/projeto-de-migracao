public with sharing class ProductMigrationController {

    private static final String NAMED_CREDENTIAL = 'callout:Production_Org';
    private static final String API_VERSION      = 'v59.0';

    private static final List<String> PRODUCT_FIELDS = new List<String>{
        'Name', 'Description', 'Family', 'IsActive'
    };

    private static final Map<String, String> FIELD_LABELS = new Map<String, String>{
        'Name'        => 'Nome',
        'Description' => 'Descrição',
        'Family'      => 'Família',
        'IsActive'    => 'Status'
    };

    // ── Step 1 ────────────────────────────────────────────

    @AuraEnabled(cacheable=true)
    public static List<Product2> getProducts() {
        return [
            SELECT Id, Name, ProductCode, Family, IsActive, Migrado__c
            FROM Product2
            ORDER BY Name
        ];
    }

    // ── Step 2 ────────────────────────────────────────────

    @AuraEnabled
    public static List<DiffResult> getDiff(List<String> productCodes) {
        Map<String, Product2>           hmlProducts  = queryHml(productCodes);
        Map<String, Map<String, Object>> prodProducts = queryProd(productCodes);

        List<DiffResult> results = new List<DiffResult>();

        for (String code : productCodes) {
            Product2 hml = hmlProducts.get(code);
            if (hml == null) continue;

            Map<String, Object> prod = prodProducts.get(code);

            DiffResult result    = new DiffResult();
            result.productCode   = code;
            result.productName   = hml.Name;
            result.fields        = buildFieldDiffs(hml, prod);
            result.status        = resolveStatus(prod, result.fields);

            results.add(result);
        }

        return results;
    }

    // ── Private helpers ───────────────────────────────────

    private static Map<String, Product2> queryHml(List<String> productCodes) {
        Map<String, Product2> result = new Map<String, Product2>();
        for (Product2 p : [
            SELECT Id, Name, ProductCode, Description, Family, IsActive
            FROM Product2
            WHERE ProductCode IN :productCodes
        ]) {
            result.put(p.ProductCode, p);
        }
        return result;
    }

    private static Map<String, Map<String, Object>> queryProd(List<String> productCodes) {
        String fields = 'Id,Name,ProductCode,Description,Family,IsActive';
        String codes  = '\'' + String.join(productCodes, '\',\'') + '\'';
        String soql   = 'SELECT ' + fields + ' FROM Product2 WHERE ProductCode IN (' + codes + ')';

        HttpRequest req = new HttpRequest();
        req.setEndpoint(NAMED_CREDENTIAL + '/services/data/' + API_VERSION + '/query?q=' + EncodingUtil.urlEncode(soql, 'UTF-8'));
        req.setMethod('GET');
        req.setTimeout(10000);

        HttpResponse res = new Http().send(req);

        if (res.getStatusCode() != 200) {
            throw new AuraHandledException('Erro ao conectar com Produção (HTTP ' + res.getStatusCode() + ')');
        }

        Map<String, Map<String, Object>> result = new Map<String, Map<String, Object>>();
        Map<String, Object> body    = (Map<String, Object>) JSON.deserializeUntyped(res.getBody());
        List<Object>        records = (List<Object>) body.get('records');

        for (Object rec : records) {
            Map<String, Object> recMap = (Map<String, Object>) rec;
            result.put((String) recMap.get('ProductCode'), recMap);
        }
        return result;
    }

    private static List<FieldDiff> buildFieldDiffs(Product2 hml, Map<String, Object> prod) {
        List<FieldDiff> diffs = new List<FieldDiff>();

        for (String fieldName : PRODUCT_FIELDS) {
            String hmlValue  = String.valueOf(hml.get(fieldName));
            String prodValue = prod != null ? String.valueOf(prod.get(fieldName)) : null;
            String status    = prod == null ? 'NEW' : (hmlValue == prodValue ? 'EQUAL' : 'CHANGED');

            if (status == 'EQUAL') continue;

            FieldDiff fd    = new FieldDiff();
            fd.fieldName    = fieldName;
            fd.fieldLabel   = FIELD_LABELS.get(fieldName);
            fd.hmlValue     = hmlValue;
            fd.prodValue    = prodValue;
            fd.status       = status;
            diffs.add(fd);
        }
        return diffs;
    }

    private static String resolveStatus(Map<String, Object> prod, List<FieldDiff> fields) {
        if (prod == null)      return 'NEW';
        if (fields.isEmpty())  return 'EQUAL';
        return 'CHANGED';
    }

    // ── Step 3 ────────────────────────────────────────────

    @AuraEnabled
    public static MigrateResult migrate(List<String> productCodes) {
        Map<String, Product2> hmlProducts = queryHml(productCodes);

        MigrateResult result  = new MigrateResult();
        result.records        = new List<MigrateRecord>();
        result.successCount   = 0;
        result.errorCount     = 0;

        for (String code : productCodes) {
            Product2 hml = hmlProducts.get(code);
            if (hml == null) continue;

            MigrateRecord rec = upsertToProd(hml, code);
            result.records.add(rec);
            if (rec.success) result.successCount++;
            else             result.errorCount++;
        }

        // Mark Migrado__c = true for all successes in HML
        List<String> successCodes = new List<String>();
        for (MigrateRecord rec : result.records) {
            if (rec.success) successCodes.add(rec.productCode);
        }
        if (!successCodes.isEmpty()) {
            List<Product2> toUpdate = [
                SELECT Id FROM Product2 WHERE ProductCode IN :successCodes
            ];
            for (Product2 p : toUpdate) p.Migrado__c = true;
            update toUpdate;
        }

        return result;
    }

    private static MigrateRecord upsertToProd(Product2 hml, String code) {
        Map<String, Object> payload = new Map<String, Object>();
        for (String f : PRODUCT_FIELDS) {
            payload.put(f, hml.get(f));
        }

        HttpRequest req = new HttpRequest();
        req.setEndpoint(
            NAMED_CREDENTIAL + '/services/data/' + API_VERSION +
            '/sobjects/Product2/ProductCode/' + EncodingUtil.urlEncode(code, 'UTF-8')
        );
        req.setMethod('PATCH');
        req.setHeader('Content-Type', 'application/json');
        req.setBody(JSON.serialize(payload));
        req.setTimeout(10000);

        MigrateRecord rec   = new MigrateRecord();
        rec.productCode     = code;
        rec.productName     = hml.Name;

        try {
            HttpResponse res    = new Http().send(req);
            // 200 = updated, 201 = created, 204 = no content (success variants)
            Integer status      = res.getStatusCode();
            rec.success         = (status == 200 || status == 201 || status == 204);
            if (!rec.success) {
                rec.errorMessage = 'HTTP ' + status + ': ' + res.getBody();
            }
        } catch (Exception e) {
            rec.success      = false;
            rec.errorMessage = e.getMessage();
        }

        return rec;
    }

    // ── Wrapper classes ───────────────────────────────────

    public class MigrateResult {
        @AuraEnabled public Integer           successCount;
        @AuraEnabled public Integer           errorCount;
        @AuraEnabled public List<MigrateRecord> records;
    }

    public class MigrateRecord {
        @AuraEnabled public String  productCode;
        @AuraEnabled public String  productName;
        @AuraEnabled public Boolean success;
        @AuraEnabled public String  errorMessage;
    }

    public class DiffResult {
        @AuraEnabled public String          productCode;
        @AuraEnabled public String          productName;
        @AuraEnabled public String          status;
        @AuraEnabled public List<FieldDiff> fields;
    }

    public class FieldDiff {
        @AuraEnabled public String fieldName;
        @AuraEnabled public String fieldLabel;
        @AuraEnabled public String hmlValue;
        @AuraEnabled public String prodValue;
        @AuraEnabled public String status;
    }
}
