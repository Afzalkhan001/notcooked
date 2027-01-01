// Private files that are opened to everyone in Azure, Google Cloud and AWS.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const at = async (files: Record<string, string>) => (await findings(files, ['public-bucket'])).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
const tf = (text: string) => at({ 'infra/main.tf': text });

describe('public-bucket: Azure', () => {
  const container = (name: string, access: string, allowed = 'true') => `resource "azurerm_storage_account" "a" {\n  allow_nested_items_to_be_public = ${allowed}\n}\nresource "azurerm_storage_container" "c" {\n  name = "${name}"\n  container_access_type = "${access}"\n}\n`;

  it('finds containers with private files that are open', async () => {
    expect(await tf(container('cvs', 'blob'))).toEqual(['infra/main.tf:6 high']);
    expect(await tf(container('patient-documents', 'container'))).toEqual(['infra/main.tf:6 high']);
    for (const ok of [container('cvs', 'private'), container('images', 'blob'), container('$web', 'blob'), container('public-reports', 'blob'), container('documentation', 'blob'), container('licenses', 'blob'), container('cvs', 'blob', 'false')]) expect([ok, await tf(ok)]).toEqual([ok, []]);
    // Nothing said about the account: older providers open it, Azure itself and newer ones refuse.
    const silent = 'resource "azurerm_storage_container" "c" {\n  name = "cvs"\n  container_access_type = "blob"\n}\n';
    const provider = (version: string) => `terraform {\n  required_providers {\n    azurerm = {\n      source = "hashicorp/azurerm"\n      version = "${version}"\n    }\n  }\n}\n`;
    expect(await tf(silent)).toEqual([]);
    expect(await tf(silent + provider('~> 5.0'))).toEqual([]);
    expect(await tf(silent + provider('~> 4.1'))).toEqual(['infra/main.tf:3 medium']);
    // The switch on the account only permits, it opens nothing.
    expect(await tf('resource "azurerm_storage_account" "a" {\n  name = "invoices"\n  allow_nested_items_to_be_public = true\n}\n')).toEqual([]);
  });

  it('reads Bicep, the az command and the SDKs', async () => {
    const allowed = { 'account.bicep': "resource a 'Microsoft.Storage/storageAccounts@2023-01-01' = {\n  name: 'shop'\n  properties: { allowBlobPublicAccess: true }\n}\n" };
    expect(await at({ ...allowed, 'main.bicep': "resource c 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-01-01' = {\n  name: '${store.name}/default/invoices'\n  properties: {\n    publicAccess: 'Container'\n  }\n}\n" })).toEqual(['main.bicep:4 high']);
    expect(await at({ ...allowed, 'setup.sh': 'az storage container create -n cvs --public-access blob\naz storage container create -n cvs --public-access blob --connection-string UseDevelopmentStorage=true\naz storage container create -n cvs2 --account-name shop\naz storage container create -n assets --public-access blob\n' })).toEqual(['setup.sh:1 high']);
    expect(await at({ ...allowed, 'src/storage.ts': "const CONTAINER = 'patient-documents';\nexport async function init() {\n  const client = service.getContainerClient(CONTAINER);\n  await client.createIfNotExists({ access: 'blob' });\n  await service.getContainerClient('thumbnails').createIfNotExists({ access: 'blob' });\n  await service.getContainerClient('invoices').createIfNotExists();\n}\n" })).toEqual(['src/storage.ts:4 high']);
    expect(await at({ ...allowed, 'app/storage.py': "from azure.storage.blob import PublicAccess\nservice.create_container('invoices', public_access='container')\nservice.create_container('contracts', public_access=PublicAccess.Blob)\nservice.create_container('logos', public_access='blob')\nservice.create_container('scans')\n" })).toEqual(['app/storage.py:2 high', 'app/storage.py:3 high']);
  });
});

describe('public-bucket: Google Cloud', () => {
  const member = (role: string, who = 'allUsers', bucket = 'patients') => `resource "google_storage_bucket" "${bucket}" {\n  name = "clinic-${bucket}"\n}\nresource "google_storage_bucket_iam_member" "m" {\n  bucket = google_storage_bucket.${bucket}.name\n  role = "${role}"\n  member = "${who}"\n}\n`;

  it('finds buckets that everyone may read or change', async () => {
    expect(await tf(member('roles/storage.objectViewer'))).toEqual(['infra/main.tf:7 high']);
    expect(await tf(member('roles/storage.objectViewer', 'allAuthenticatedUsers'))).toEqual(['infra/main.tf:7 high']);
    expect(await tf(member('roles/storage.objectAdmin', 'allUsers', 'site'))).toEqual(['infra/main.tf:7 critical']);
    expect(await tf(member('roles/storage.objectViewer', 'allUsers', 'assets'))).toEqual([]);
    expect(await tf(member('roles/storage.objectAdmin', 'serviceAccount:api@shop.iam.gserviceaccount.com'))).toEqual([]);
    expect(await tf(member('roles/storage.objectViewer').replace('  name =', '  public_access_prevention = "enforced"\n  name ='))).toEqual([]);
    expect(await tf('resource "google_cloud_run_service_iam_member" "web" {\n  role = "roles/run.invoker"\n  member = "allUsers"\n}\n')).toEqual([]);
    expect(await tf('resource "google_storage_bucket_iam_binding" "m" {\n  bucket = "invoices"\n  role = "roles/storage.objectViewer"\n  members = ["allUsers"]\n}\n')).toEqual(['infra/main.tf:4 high']);
  });

  it('reads scripts and code', async () => {
    expect(await at({ 'setup.sh': 'gsutil iam ch allUsers:objectViewer gs://patients\ngsutil iam ch allUsers:objectViewer gs://site-assets\ngsutil iam ch -d allUsers:objectViewer gs://patients\ngsutil iam ch allUsers:objectAdmin gs://site\ngcloud storage buckets add-iam-policy-binding gs://invoices --member=allUsers --role=roles/storage.objectViewer\n' })).toEqual(['setup.sh:1 high', 'setup.sh:4 critical', 'setup.sh:5 high']);
    expect(await at({ 'src/files.ts': 'export async function save(id: string, buf: Buffer) {\n  const file = bucket.file(`invoices/${id}.pdf`);\n  await file.save(buf);\n  await file.makePublic();\n  return file.publicUrl();\n}\nexport async function avatar(id: string) {\n  await bucket.file(`avatars/${id}.png`).makePublic();\n}\nexport async function chart(id: string) {\n  await bucket.file(`charts/${id}.png`).makePublic();\n}\n' })).toEqual(['src/files.ts:4 high']);
    expect(await at({ 'app/files.py': 'def save_contract(data, key):\n    blob = bucket.blob(key)\n    blob.upload_from_string(data)\n    blob.make_public()\n\ndef save_logo(data, key):\n    blob = bucket.blob(key)\n    blob.make_public()\n' })).toEqual(['app/files.py:4 high']);
  });

  it('finds tables that every Google user can read', async () => {
    const dataset = (id: string, access: string) => `resource "google_bigquery_dataset" "d" {\n  dataset_id = "${id}"\n  access {\n    role = "READER"\n    ${access}\n  }\n}\n`;
    expect(await tf(dataset('orders', 'special_group = "allAuthenticatedUsers"'))).toEqual(['infra/main.tf:5 high']);
    expect(await tf(dataset('orders', 'special_group = "projectOwners"'))).toEqual([]);
    expect(await tf(dataset('open_data', 'special_group = "allAuthenticatedUsers"'))).toEqual([]);
  });
});

describe('public-bucket: AWS', () => {
  it('finds database copies that are given to everyone', async () => {
    expect(await tf('resource "aws_db_snapshot" "s" {\n  shared_accounts = ["all"]\n}\n')).toEqual(['infra/main.tf:2 critical']);
    expect(await tf('resource "aws_db_snapshot" "s" {\n  shared_accounts = ["123456789012"]\n}\n')).toEqual([]);
    expect(await at({ 'copy.sh': 'aws rds modify-db-snapshot-attribute --db-snapshot-identifier prod --attribute-name restore --values-to-add all\naws rds modify-db-snapshot-attribute --db-snapshot-identifier prod --attribute-name restore --values-to-remove all\naws rds modify-db-snapshot-attribute --db-snapshot-identifier prod --attribute-name restore --values-to-add 123456789012\naws ec2 modify-snapshot-attribute --snapshot-id snap-1 --attribute createVolumePermission --operation-type add --group-names all\n' })).toEqual(['copy.sh:1 critical', 'copy.sh:4 critical']);
    expect(await at({ 'copy.py': "rds.modify_db_snapshot_attribute(DBSnapshotIdentifier='prod', AttributeName='restore', ValuesToAdd=['all'])\n" })).toEqual(['copy.py:1 critical']);
  });

  it('finds private buckets opened in CDK and with the aws command', async () => {
    const cdk = (name: string, id = 'Files') => ({ 'stack.ts': `import * as s3 from 'aws-cdk-lib/aws-s3';\nnew s3.Bucket(this, '${id}', {\n  bucketName: '${name}',\n  publicReadAccess: true,\n});\n` });
    expect(await at(cdk('clinic-invoices'))).toEqual(['stack.ts:4 high']);
    expect(await at(cdk('shop-site'))).toEqual([]);
    expect(await at({ 'put.sh': 'aws s3 cp out.pdf s3://clinic/invoices/1.pdf --acl public-read\naws s3 sync dist s3://shop-site --acl public-read\naws s3api put-bucket-acl --bucket shop --acl public-read-write\n' })).toEqual(['put.sh:1 high', 'put.sh:3 critical']);
  });
});
