// Databases, server logins and admin ports that the whole internet can reach.
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupProjects, findings } from '../test-helpers.js';

afterAll(cleanupProjects);

const at = async (files: Record<string, string>) => (await findings(files, ['open-port'])).map((f) => `${f.file}:${f.line} ${f.severity}`).sort();
const tf = (text: string, more: Record<string, string> = {}) => at({ 'infra/main.tf': text, ...more });

describe('open-port: AWS', () => {
  const group = (ingress: string) => `resource "aws_security_group" "x" {\n  ${ingress}\n  egress {\n    from_port   = 0\n    to_port     = 0\n    protocol    = "-1"\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n}\n`;
  const ingress = (port: string, source = 'cidr_blocks = ["0.0.0.0/0"]', protocol = 'tcp') => `ingress {\n    from_port = ${port}\n    to_port = ${port}\n    protocol = "${protocol}"\n    ${source}\n  }`;

  it('finds open database, login and "every port" rules, and accepts the rest', async () => {
    expect(await tf(group(ingress('5432')))).toEqual(['infra/main.tf:2 high']);
    expect(await tf(group(ingress('22')))).toEqual(['infra/main.tf:2 medium']);
    expect(await tf(group(ingress('0', 'cidr_blocks = ["0.0.0.0/0"]', '-1')))).toEqual(['infra/main.tf:2 high']);
    expect(await tf(group(ingress('6379', 'ipv6_cidr_blocks = ["::/0"]')))).toEqual(['infra/main.tf:2 high']);
    expect(await tf(group(ingress('3306', 'cidr_blocks = ["0.0.0.0/1", "128.0.0.0/1"]')))).toEqual(['infra/main.tf:2 high']);
    for (const ok of [ingress('443'), ingress('80'), ingress('3000'), ingress('5432', 'security_groups = [aws_security_group.app.id]'), ingress('5432', 'cidr_blocks = ["10.0.0.0/8"]'), ingress('22', 'cidr_blocks = ["203.0.113.10/32"]'), ingress('5432', 'self = true'), ingress('-1', 'cidr_blocks = ["0.0.0.0/0"]', 'icmp'), ingress('3389', 'cidr_blocks = ["0.0.0.0/0"]', 'udp'), ''])
      expect([ok, await tf(group(ok))]).toEqual([ok, []]);
  });

  it('follows variables and modules, and stays silent when it cannot know', async () => {
    const text = group(ingress('var.port', 'cidr_blocks = var.cidrs'));
    const vars = (cidrs: string) => ({ 'infra/variables.tf': `variable "port" {\n  default = 5432\n}\nvariable "cidrs" {\n  type = list(string)\n  ${cidrs}\n}\n` });
    const [f] = await findings({ 'infra/main.tf': text, ...vars('default = ["0.0.0.0/0"]') }, ['open-port']);
    expect(`${f?.file}:${f?.line}`).toBe('infra/main.tf:2');
    expect(f!.message).toContain('infra/variables.tf');
    expect(await tf(text, vars(''))).toEqual([]);
    expect(await tf(text, { ...vars('default = ["10.0.0.0/8"]') })).toEqual([]);
  });

  it('reads single rules, repeated blocks, CloudFormation, CDK, Pulumi and the command line', async () => {
    expect(await tf('resource "aws_security_group_rule" "a" {\n  type = "ingress"\n  from_port = 27017\n  to_port = 27017\n  protocol = "tcp"\n  cidr_blocks = ["0.0.0.0/0"]\n}\nresource "aws_security_group_rule" "b" {\n  type = "egress"\n  from_port = 0\n  to_port = 65535\n  protocol = "tcp"\n  cidr_blocks = ["0.0.0.0/0"]\n}\n')).toEqual(['infra/main.tf:1 high']);
    expect(await tf('resource "aws_vpc_security_group_ingress_rule" "a" {\n  cidr_ipv4 = "0.0.0.0/0"\n  ip_protocol = "-1"\n}\n')).toEqual(['infra/main.tf:1 high']);
    expect(await tf('resource "aws_security_group" "x" {\n  dynamic "ingress" {\n    for_each = [443, 3306]\n    content {\n      from_port = ingress.value\n      to_port = ingress.value\n      protocol = "tcp"\n      cidr_blocks = ["0.0.0.0/0"]\n    }\n  }\n}\n')).toEqual(['infra/main.tf:2 high']);
    expect(await at({ 'template.yaml': "Resources:\n  Sg:\n    Type: AWS::EC2::SecurityGroup\n    Properties:\n      SecurityGroupIngress:\n        - { IpProtocol: tcp, FromPort: 443, ToPort: 443, CidrIp: 0.0.0.0/0 }\n        - IpProtocol: tcp\n          FromPort: 3389\n          ToPort: 3389\n          CidrIp: 0.0.0.0/0\n" })).toEqual(['template.yaml:7 high']);
    expect(await at({ 'stack.ts': "import * as ec2 from 'aws-cdk-lib/aws-ec2';\nsg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443));\nsg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(3306));\nsg.addIngressRule(ec2.Peer.ipv4('10.0.0.0/16'), ec2.Port.tcp(5432));\n// sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(5432));\n" })).toEqual(['stack.ts:3 high']);
    expect(await at({ 'stack.py': 'from aws_cdk import aws_ec2 as ec2\nsg.add_ingress_rule(ec2.Peer.any_ipv4(), ec2.Port.tcp(22), "ssh")\n' })).toEqual(['stack.py:2 medium']);
    expect(await at({ 'index.ts': "import * as aws from '@pulumi/aws';\nnew aws.ec2.SecurityGroup('db', {\n  ingress: [{ protocol: 'tcp', fromPort: 5432, toPort: 5432, cidrBlocks: ['0.0.0.0/0'] }],\n});\n" })).toEqual(['index.ts:3 high']);
    expect(await at({ 'deploy.sh': 'aws ec2 authorize-security-group-ingress --group-id $SG --protocol tcp --port 443 --cidr 0.0.0.0/0\naws ec2 authorize-security-group-ingress --group-id $SG \\\n  --protocol tcp --port 5432 --cidr 0.0.0.0/0\n' })).toEqual(['deploy.sh:2 high']);
  });

  it('finds databases with a public address, worse when the port is open too', async () => {
    const db = 'resource "aws_db_instance" "main" {\n  engine = "postgres"\n  publicly_accessible = true\n}\n';
    expect(await tf(db)).toEqual(['infra/main.tf:3 medium']);
    expect(await tf(db + group(ingress('5432')))).toEqual(['infra/main.tf:3 high', 'infra/main.tf:6 high']);
    expect(await tf(db.replace('true', 'false'))).toEqual([]);
    expect(await tf(db.replace('  publicly_accessible = true\n', ''))).toEqual([]);
    expect(await at({ 'stack.ts': "import * as rds from 'aws-cdk-lib/aws-rds';\nnew rds.DatabaseInstance(this, 'Db', {\n  publiclyAccessible: true,\n});\n" })).toEqual(['stack.ts:3 medium']);
    const placed = (more: string) => at({ 'stack.ts': `import * as rds from 'aws-cdk-lib/aws-rds';\nnew rds.DatabaseInstance(this, 'Db', {\n  vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },\n${more}});\n` });
    expect(await placed('')).toEqual(['stack.ts:3 medium']);
    expect(await placed('  publiclyAccessible: false,\n')).toEqual([]);
    expect(await tf('resource "aws_network_acl_rule" "back" {\n  egress = false\n  protocol = "tcp"\n  rule_action = "allow"\n  cidr_block = "0.0.0.0/0"\n  from_port = 1024\n  to_port = 65535\n}\n')).toEqual([]);
    expect(await at({ 'make_db.py': "import boto3\nrds.create_db_instance(DBInstanceIdentifier='shop',\n    PubliclyAccessible=True)\n" })).toEqual(['make_db.py:3 medium']);
  });

  it('says nothing about examples and test set-ups', async () => {
    expect(await at({ 'examples/main.tf': group(ingress('5432')), 'infra/dev/main.tf': group(ingress('22')) })).toEqual([]);
  });
});

describe('open-port: Azure and Google Cloud', () => {
  it('reads Azure network rules', async () => {
    const rule = (more: string) => `resource "azurerm_network_security_rule" "r" {\n  direction = "Inbound"\n  access = "Allow"\n  protocol = "Tcp"\n  source_port_range = "*"\n  destination_address_prefix = "*"\n  ${more}\n}\n`;
    expect(await tf(rule('source_address_prefix = "*"\n  destination_port_range = "3389"'))).toEqual(['infra/main.tf:1 high']);
    expect(await tf(rule('source_address_prefix = "Internet"\n  destination_port_range = "20-4000"'))).toEqual(['infra/main.tf:1 high']);
    expect(await tf(rule('source_address_prefix = "203.0.113.4"\n  destination_port_range = "22"'))).toEqual([]);
    expect(await tf(rule('source_address_prefix = "*"\n  destination_port_range = "443"'))).toEqual([]);
    expect(await tf(rule('source_address_prefix = "*"\n  destination_port_range = "22"').replace('"Allow"', '"Deny"'))).toEqual([]);
    expect(await tf(rule('source_address_prefix = "*"\n  destination_port_range = "22"').replace('"Inbound"', '"Outbound"'))).toEqual([]);
    expect(await at({ 'main.bicep': "resource nsg 'Microsoft.Network/networkSecurityGroups@2023-05-01' = {\n  name: 'web'\n  properties: {\n    securityRules: [\n      {\n        name: 'ssh'\n        properties: { direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: '*', sourcePortRange: '*', destinationPortRange: '1433', destinationAddressPrefix: '*', priority: 100 }\n      }\n    ]\n  }\n}\n" })).toEqual(['main.bicep:7 high']);
  });

  it('reads Azure database firewalls and the az command', async () => {
    const fw = (end: string) => `resource "azurerm_postgresql_flexible_server_firewall_rule" "all" {\n  start_ip_address = "0.0.0.0"\n  end_ip_address = "${end}"\n}\n`;
    expect(await tf(fw('255.255.255.255'))).toEqual(['infra/main.tf:2 high']);
    expect(await tf(fw('0.0.0.0'))).toEqual(['infra/main.tf:2 low']);
    expect(await at({ 'main.bicep': "resource fw 'Microsoft.Sql/servers/firewallRules@2023-08-01' = {\n  parent: sql\n  name: 'AllowAll'\n  properties: {\n    startIpAddress: '0.0.0.0'\n    endIpAddress: '255.255.255.255'\n  }\n}\n" })).toEqual(['main.bicep:5 high']);
    expect(await at({ 'deploy.sh': 'az postgres flexible-server create -n shop --public-access 0.0.0.0-255.255.255.255\naz sql server firewall-rule create -s srv -g rg -n all --start-ip-address 0.0.0.0 --end-ip-address 255.255.255.255\naz sql server firewall-rule create -s srv -g rg -n me --start-ip-address 203.0.113.4 --end-ip-address 203.0.113.4\naz vm open-port -g rg -n vm --port 80,443\naz vm open-port -g rg -n vm --port 3389\n' })).toEqual(['deploy.sh:1 high', 'deploy.sh:2 high', 'deploy.sh:5 high']);
  });

  it('reads Google Cloud firewalls and Cloud SQL', async () => {
    const rule = (source: string, allow: string) => `resource "google_compute_firewall" "f" {\n  network = "default"\n  ${source}\n  allow {\n    protocol = "tcp"\n    ${allow}\n  }\n}\n`;
    expect(await tf(rule('source_ranges = ["0.0.0.0/0"]', 'ports = ["80", "5432"]'))).toEqual(['infra/main.tf:1 high']);
    expect(await tf(rule('source_ranges = ["0.0.0.0/0"]', ''))).toEqual(['infra/main.tf:1 high']);
    expect(await tf(rule('source_ranges = ["0.0.0.0/0"]', 'ports = ["80", "443"]'))).toEqual([]);
    expect(await tf(rule('source_ranges = ["35.235.240.0/20"]', 'ports = ["22"]'))).toEqual([]);
    expect(await tf(rule('source_tags = ["web"]', 'ports = ["5432"]'))).toEqual([]);
    expect(await tf(rule('direction = "EGRESS"\n  source_ranges = ["0.0.0.0/0"]', 'ports = ["5432"]'))).toEqual([]);
    const sql = (net: string) => `resource "google_sql_database_instance" "db" {\n  settings {\n    ip_configuration {\n      ipv4_enabled = true\n      ${net}\n    }\n  }\n}\n`;
    expect(await tf(sql('authorized_networks {\n        value = "0.0.0.0/0"\n      }'))).toEqual(['infra/main.tf:6 high']);
    expect(await tf(sql(''))).toEqual([]);
    expect(await tf(sql('authorized_networks {\n        value = "203.0.113.7/32"\n      }'))).toEqual([]);
    expect(await at({ 'setup.sh': 'gcloud compute firewall-rules create a --allow=tcp:5432 --source-ranges=0.0.0.0/0\ngcloud compute firewall-rules create b --allow=tcp:22\ngcloud compute firewall-rules create c --allow=tcp:22 --source-tags=bastion\ngcloud compute firewall-rules create d --allow tcp:80,tcp:443\ngcloud sql instances patch db --authorized-networks=0.0.0.0/0\n' })).toEqual(['setup.sh:1 high', 'setup.sh:2 medium', 'setup.sh:5 high']);
  });
});

describe('open-port: rules that are made from a list', () => {
  const nets = (cidr: string) => `[\n    { name = "office", cidr = "203.0.113.4/32" },\n    { name = "all", cidr = "${cidr}" },\n  ]`;

  it('reports the entry of the list that opens the database', async () => {
    const sql = 'resource "google_sql_database_instance" "db" {\n  settings {\n    ip_configuration {\n      dynamic "authorized_networks" {\n        for_each = var.nets\n        iterator = net\n        content {\n          value = net.value.cidr\n        }\n      }\n    }\n  }\n}\nvariable "nets" {\n  default = NETS\n}\n';
    expect(await tf(sql.replace('NETS', nets('0.0.0.0/0')))).toEqual(['infra/main.tf:17 high']);
    expect(await tf(sql.replace('NETS', nets('198.51.100.7/32')))).toEqual([]);
    expect(await tf(sql.replace('  default = NETS\n', ''))).toEqual([]);

    const azure = 'variable "nets" {}\nresource "azurerm_postgresql_flexible_server_firewall_rule" "r" {\n  for_each = { for n in var.nets : n.name => n }\n  start_ip_address = each.value.first\n  end_ip_address = each.value.last\n}\n';
    const call = (last: string, dir = 'infra') => ({ [`${dir}/main.tf`]: `module "db" {\n  source = "${'../'.repeat(dir.split('/').length - 1) || './'}db"\n  nets = [\n    { name = "office", first = "203.0.113.4", last = "203.0.113.4" },\n    { name = "x", first = "0.0.0.0", last = "${last}" },\n  ]\n}\n` });
    expect(await at({ 'infra/db/main.tf': azure, ...call('255.255.255.255') })).toEqual(['infra/main.tf:5 high']);
    expect(await at({ 'infra/db/main.tf': azure, ...call('0.0.0.0') })).toEqual(['infra/main.tf:5 low']);
    expect(await at({ 'infra/db/main.tf': azure, ...call('0.0.0.9') })).toEqual([]);
    // The module is for live use too, but only the practice set-up opens it.
    expect(await at({ 'infra/db/main.tf': azure, ...call('255.255.255.255', 'infra/dev') })).toEqual([]);
  });

  it('looks at every caller of a module, and at each place once', async () => {
    const db = { 'infra/db/main.tf': 'variable "allowed" {\n  default = ["10.0.0.0/8"]\n}\nvariable "open" {\n  default = false\n}\nresource "aws_security_group_rule" "in" {\n  type = "ingress"\n  from_port = 3306\n  to_port = 3306\n  protocol = "tcp"\n  cidr_blocks = var.allowed\n}\nresource "aws_db_instance" "db" {\n  publicly_accessible = var.open\n}\n' };
    expect(await at({ ...db, 'infra/places.tf': 'module "db" {\n  for_each = {\n    paris = ["10.0.0.0/8"]\n    oslo  = ["0.0.0.0/0"]\n  }\n  source = "./db"\n  allowed = each.value\n}\n' })).toEqual(['infra/places.tf:4 high']);
    const calls = (cidr: string, open: string) => ({ 'infra/main.tf': `module "a" {\n  source = "./db"\n}\nmodule "b" {\n  source = "./db"\n  allowed = ["${cidr}"]\n  open = ${open}\n}\nmodule "c" {\n  source = "./db"\n  allowed = ["10.1.0.0/16"]\n}\n` });
    expect(await at({ ...db, ...calls('0.0.0.0/0', 'true') })).toEqual(['infra/main.tf:6 high', 'infra/main.tf:7 high']);
    expect(await at({ ...db, ...calls('10.2.0.0/16', 'false') })).toEqual([]);
    expect(await at({ 'infra/db/main.tf': db['infra/db/main.tf'].replace('= var.open', '= true'), ...calls('10.2.0.0/16', 'false') })).toEqual(['infra/db/main.tf:15 medium']);
  });

  it('is silent about entries that the loop leaves out, and about the file for developers', async () => {
    expect(await tf('variable "nets" {\n  default = [\n    { name = "office", cidr = "203.0.113.4/32", db = true },\n    { name = "web", cidr = "0.0.0.0/0", db = false },\n  ]\n}\nresource "aws_vpc_security_group_ingress_rule" "db" {\n  for_each = { for n in var.nets : n.name => n if n.db }\n  cidr_ipv4 = each.value.cidr\n  from_port = 5432\n  to_port = 5432\n  ip_protocol = "tcp"\n}\n')).toEqual([]);
    const ranges = (place: string, end: string) => ({ [`infra/db.${place}.bicepparam`]: `using './db.bicep'\nparam ranges = [\n  { name: 'all', on: true, a: '0.0.0.0', b: '${end}' }\n]\n` });
    const db = (filter: string) => ({ 'infra/db.bicep': `param ranges array = []\nresource r 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = [for x in ranges: ${filter}{\n  name: x.name\n  properties: { startIpAddress: x.a, endIpAddress: x.b }\n}]\n` });
    expect(await at({ ...db(''), ...ranges('prod', '255.255.255.255') })).toEqual(['infra/db.prod.bicepparam:3 high']);
    expect(await at({ ...db(''), ...ranges('dev', '255.255.255.255') })).toEqual([]);
    expect(await at({ ...db('if (x.on) '), ...ranges('prod', '255.255.255.255') })).toEqual([]);
  });

  it('reads groups of rules in Terraform, Bicep and ARM', async () => {
    const sg = (rules: string) => tf(`locals {\n  rules = ${rules}\n}\nresource "aws_security_group" "x" {\n  dynamic "ingress" {\n    for_each = local.rules\n    content {\n      from_port = ingress.value.port\n      to_port = ingress.value.port\n      protocol = "tcp"\n      cidr_blocks = ingress.value.from\n    }\n  }\n}\n`);
    expect(await sg('[\n    { port = 443, from = ["0.0.0.0/0"] },\n    { port = 5432, from = ["0.0.0.0/0"] },\n  ]')).toEqual(['infra/main.tf:4 high']);
    expect(await sg('{\n    web = { port = 443, from = ["0.0.0.0/0"] }\n    db  = { port = 5432, from = ["10.0.0.0/8"] }\n  }')).toEqual([]);

    const nsg = (rule: string) => at({ 'infra/net.bicep': "param open array = []\nresource nsg 'Microsoft.Network/networkSecurityGroups@2023-05-01' = {\n  name: 'web'\n  properties: {\n    securityRules: [for (r, i) in open: {\n      name: r.name\n      properties: { direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: r.from, destinationPortRange: string(r.port), priority: i }\n    }]\n  }\n}\n".replace('string(r.port)', 'r.port'), 'infra/main.bicep': `module net 'net.bicep' = {\n  name: 'net'\n  params: {\n    open: [\n      { name: 'web', from: '*', port: '443' }\n      ${rule}\n    ]\n  }\n}\n` });
    expect(await nsg("{ name: 'rdp', from: '*', port: '3389' }")).toEqual(['infra/main.bicep:6 high']);
    expect(await nsg("{ name: 'rdp', from: '10.0.0.0/8', port: '3389' }")).toEqual([]);

    const arm = (end: string) => at({ 'azuredeploy.json': `{\n  "$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",\n  "parameters": { "nets": { "type": "array", "defaultValue": [\n    { "a": "203.0.113.4", "b": "203.0.113.4" },\n    { "a": "0.0.0.0", "b": "${end}" }\n  ] } },\n  "resources": [{ "type": "Microsoft.Sql/servers/firewallRules", "name": "x", "copy": { "name": "r", "count": "[length(parameters('nets'))]" },\n    "properties": { "startIpAddress": "[parameters('nets')[copyIndex()].a]", "endIpAddress": "[parameters('nets')[copyIndex()].b]" } }]\n}` });
    expect(await arm('255.255.255.255')).toEqual(['azuredeploy.json:5 high']);
    expect(await arm('0.0.0.4')).toEqual([]);
  });
});

describe('open-port: containers', () => {
  const compose = (service: string, file = 'docker-compose.yml', beside = '') => at({ [file]: `services:\n  db:\n${service.replace(/^/gm, '    ')}\n${beside}` });

  it('finds published databases, by how likely the file runs on a server', async () => {
    const pg = 'image: postgres:16\nenvironment:\n  POSTGRES_PASSWORD: ${DB_PASSWORD}\nports:\n  - "5432:5432"';
    expect(await compose(`${pg}\nrestart: always`)).toEqual(['docker-compose.yml:7 high']);
    expect(await compose(`${pg.replace('${DB_PASSWORD}', 'postgres')}\nrestart: always`)).toEqual(['docker-compose.yml:7 critical']);
    expect(await compose(`${pg.replace('${DB_PASSWORD}', '${DB_PASSWORD:-postgres}')}\nrestart: always`)).toEqual(['docker-compose.yml:7 critical']);
    expect(await compose(pg, 'docker-compose.prod.yml')).toEqual(['docker-compose.prod.yml:7 high']);
    expect(await compose(pg, 'docker-compose.yml', '  proxy:\n    image: caddy:2\n    ports: ["80:80"]\n')).toEqual(['docker-compose.yml:7 high']);
    expect(await compose(pg)).toEqual(['docker-compose.yml:7 low']);
    for (const file of ['docker-compose.dev.yml', 'docker-compose.override.yml', '.devcontainer/docker-compose.yml', 'e2e/compose.yml']) expect([file, await compose(`${pg}\nrestart: always`, file)]).toEqual([file, []]);
  });

  it('says nothing about a file that is clearly for development', async () => {
    const pg = 'image: postgres:16\nports:\n  - "5432:5432"';
    const mysql = 'image: mysql:8\nports:\n  - "3306:3306"\nenvironment:\n  MYSQL_DATABASE: ';
    expect(await compose(`${mysql}shop_development`)).toEqual([]);
    expect(await compose(`${mysql}shop`)).toEqual(['docker-compose.yml:5 low']);
    // Nobody runs a mail catcher or a copy of a cloud on a server.
    for (const image of ['mailhog/mailhog', 'axllent/mailpit:v1', 'localstack/localstack', 'mcr.microsoft.com/azure-storage/azurite', 'amazon/dynamodb-local']) expect([image, await compose(`${pg}\nrestart: always`, undefined, `  tool:\n    image: ${image}\n`)]).toEqual([image, []]);
    expect(await compose(pg, undefined, '  web:\n    build: .\n    command: npm run dev\n')).toEqual([]);
    expect(await compose(pg, undefined, '  web:\n    build:\n      context: .\n      target: development\n')).toEqual([]);
    expect(await compose(pg, undefined, '  web:\n    build: .\n    command: node server.js\n')).toEqual(['docker-compose.yml:5 low']);
    expect(await at({ 'docker-compose.yml': `# Database for local development\nservices:\n  db:\n${pg.replace(/^/gm, '    ')}\n` })).toEqual([]);
    // A mail catcher beside a web server on port 80 is a server all the same.
    expect(await compose(pg, undefined, '  mail:\n    image: axllent/mailpit\n  proxy:\n    image: caddy:2\n    ports: ["80:80"]\n')).toEqual(['docker-compose.yml:5 high']);
  });

  it('knows which of two compose files runs on the server', async () => {
    const pg = '    image: postgres:16\n    ports:\n      - "5432:5432"\n';
    const base = { 'docker-compose.yml': `services:\n  db:\n${pg}` };
    const live = (db: string) => ({ 'docker-compose.prod.yml': `services:\n  db:\n${db}` });
    expect(await at({ ...base, ...live('    image: postgres:16\n') })).toEqual([]);
    // It only adds to the first file, so the port of the first one is open on the server.
    expect(await at({ ...base, ...live('    restart: always\n') })).toEqual(['docker-compose.yml:5 low']);
    const deploy = (files: string) => ({ 'scripts/deploy.sh': `ssh app@shop.io "docker compose ${files} up -d"\n` });
    expect(await at({ ...base, ...live('    image: postgres:16\n'), ...deploy('-f docker-compose.yml -f docker-compose.prod.yml') })).toEqual(['docker-compose.yml:5 high']);
    expect(await at({ ...base, ...live('    image: postgres:16\n'), ...deploy('-f docker-compose.prod.yml') })).toEqual([]);
    expect(await at({ ...base, ...deploy('') })).toEqual(['docker-compose.yml:5 high']);
  });

  it('accepts ports that only the server itself can reach', async () => {
    for (const port of ['"127.0.0.1:5432:5432"', '"[::1]:5432:5432"', '"${DB_BIND:-127.0.0.1}:5432:5432"']) expect([port, await compose(`image: postgres:16\nrestart: always\nports:\n  - ${port}`)]).toEqual([port, []]);
    expect(await compose('image: postgres:16\nrestart: always\nexpose: ["5432"]')).toEqual([]);
    expect(await compose('image: postgres:16\nrestart: always\nports:\n  - target: 5432\n    published: 5432\n    host_ip: 127.0.0.1')).toEqual([]);
    expect(await compose('image: node:22\nrestart: always\nports: ["3000:3000"]')).toEqual([]);
  });

  it('knows when there is no password', async () => {
    const live = (image: string, more: string, port = 6379) => compose(`image: ${image}\nrestart: always\nports: ["${port}:${port}"]\n${more}`);
    expect(await live('redis:7', '')).toEqual(['docker-compose.yml:5 critical']);
    expect(await live('redis:7', 'command: ["redis-server", "--requirepass", "${REDIS_PASSWORD}"]')).toEqual(['docker-compose.yml:5 high']);
    expect(await live('mongo:7', '', 27017)).toEqual(['docker-compose.yml:5 critical']);
    expect(await live('mongo:7', 'environment:\n  MONGO_INITDB_ROOT_USERNAME: app\n  MONGO_INITDB_ROOT_PASSWORD: ${MONGO_PASSWORD}', 27017)).toEqual(['docker-compose.yml:5 high']);
    expect(await live('elasticsearch:8.15.0', 'environment: ["xpack.security.enabled=false"]', 9200)).toEqual(['docker-compose.yml:5 critical']);
  });

  it('finds tools with their login switched off', async () => {
    expect(await compose('image: grafana/grafana\nrestart: always\nports: ["3000:3000"]\nenvironment:\n  GF_AUTH_ANONYMOUS_ENABLED: "true"\n  GF_AUTH_ANONYMOUS_ORG_ROLE: Admin')).toEqual(['docker-compose.yml:5 critical']);
    expect(await compose('image: grafana/grafana\nrestart: always\nports: ["3000:3000"]\nenvironment:\n  GF_AUTH_ANONYMOUS_ENABLED: "true"\n  GF_AUTH_ANONYMOUS_ORG_ROLE: Viewer')).toEqual([]);
    expect(await compose('image: traefik:v3\nrestart: always\nports: ["80:80", "8080:8080"]\ncommand: ["--api.insecure=true"]')).toEqual(['docker-compose.yml:5 critical']);
  });

  it('reads docker run, Kubernetes, Fly and Render', async () => {
    expect(await at({ 'scripts/deploy.sh': 'docker run -d -p 27017:27017 mongo:7\ndocker run -d -p 127.0.0.1:5432:5432 postgres\ndocker run -d -p 80:80 nginx\n' })).toEqual(['scripts/deploy.sh:1 high']);
    const svc = (type: string, port: number, more = '') => ({ 'k8s/db.yaml': `apiVersion: v1\nkind: Service\nmetadata:\n  name: db\n${more}spec:\n  type: ${type}\n  ports:\n    - port: ${port}\n` });
    expect(await at(svc('LoadBalancer', 6379))).toEqual(['k8s/db.yaml:6 high']);
    expect(await at(svc('ClusterIP', 6379))).toEqual([]);
    expect(await at(svc('LoadBalancer', 443))).toEqual([]);
    expect(await at(svc('LoadBalancer', 6379, '  annotations:\n    networking.gke.io/load-balancer-type: "Internal"\n'))).toEqual([]);
    expect(await at({ 'fly.toml': 'app = "cache"\n[[services]]\n  internal_port = 6379\n  [[services.ports]]\n    port = 6379\n' })).toEqual(['fly.toml:3 high']);
    expect(await at({ 'fly.toml': 'app = "web"\n[[services]]\n  internal_port = 8080\n  [[services.ports]]\n    port = 443\n' })).toEqual([]);
    expect(await at({ 'render.yaml': 'services:\n  - type: keyvalue\n    name: cache\n    ipAllowList:\n      - source: 0.0.0.0/0\n        description: everywhere\n' })).toEqual(['render.yaml:5 high']);
    expect(await at({ 'render.yaml': 'services:\n  - type: keyvalue\n    name: cache\n    ipAllowList: []\n' })).toEqual([]);
  });
});
