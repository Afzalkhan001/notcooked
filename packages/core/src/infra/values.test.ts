// Lists that are written in one place and turned into resources in another: loops, modules, defaults of variables.
import { afterAll, describe, expect, it } from 'vitest';
import { ProjectGraph } from '../graph.js';
import { indexProject } from '../indexer.js';
import { blocks, instances, known, type Resource, resources, spot, statements } from '../infra.js';
import { get } from '../parse/config.js';
import { cleanupProjects, makeProject } from '../test-helpers.js';

afterAll(cleanupProjects);

const graphOf = async (files: Record<string, string>): Promise<ProjectGraph> => {
  const root = makeProject(files);
  await indexProject(root);
  return ProjectGraph.load(root);
};
/** `value @file:line` of one setting, for every resource of this kind and every entry it is made from. */
const made = async (kind: string, key: string, files: Record<string, string>): Promise<string[]> => {
  const graph = await graphOf(files);
  const show = (r: Resource) => {
    const v = known(graph, r, get(r.body, key));
    const at = v && spot(r, v);
    return at ? `${v.text} @${at.file}:${at.line}` : '?';
  };
  return resources(graph).filter((r) => r.kind === kind).flatMap((r) => instances(graph, r)).map(show);
};

describe('loops', () => {
  const rule = (loop: string) => ({ 'main.bicep': `param ranges array = [\n  { start: '10.0.0.1' }\n  { start: '0.0.0.0' }\n]\nresource r 'Sql/rules@2024-01-01' = [for ${loop}: {\n  name: 'x'\n  properties: { start: ITEM }\n}]\n` });
  const bicep = (loop: string, item: string) => made('Sql/rules', 'start', { 'main.bicep': rule(loop)['main.bicep'].replace('ITEM', item) });

  it('reads the loops of Bicep', async () => {
    const both = ['10.0.0.1 @main.bicep:2', '0.0.0.0 @main.bicep:3'];
    expect(await bicep('item in ranges', 'item.start')).toEqual(both);
    expect(await bicep('(item, i) in ranges', 'item.start')).toEqual(both);
    expect(await bicep("item in ['a', 'b']", 'item')).toEqual(['a @main.bicep:7', 'b @main.bicep:7']);
    // Which entries pass the question is decided while it runs.
    expect(await bicep('item in ranges: if (item.on)', 'item.start')).toEqual(['?']);
    expect(await bicep('i in range(0, 2)', 'ranges[i].start')).toEqual(['?']);
  });

  it('follows lists through Bicep modules and files with values', async () => {
    const module = "param ranges array = []\nparam open bool = false\nresource r 'Sql/rules@2024-01-01' = [\n  for item in ranges: {\n    name: item.name\n    properties: { start: item.start, open: open }\n  }\n]\n";
    const main = "module db 'modules/db.bicep' = {\n  name: 'db'\n  params: {\n    open: true\n    ranges: [\n      { name: 'a', start: '0.0.0.0' }\n      { name: 'b', start: office }\n    ]\n  }\n}\n";
    expect(await made('Sql/rules', 'start', { 'infra/main.bicep': main, 'infra/modules/db.bicep': module })).toEqual(['0.0.0.0 @infra/main.bicep:6', '?']);
    expect(await made('Sql/rules', 'open', { 'infra/main.bicep': main, 'infra/modules/db.bicep': module })).toEqual(['true @infra/modules/db.bicep:6', 'true @infra/modules/db.bicep:6']);
    expect(await made('Sql/rules', 'start', { 'infra/db.bicep': module, 'infra/live.bicepparam': "using 'db.bicep'\n\nparam ranges = [\n  { name: 'a', start: '0.0.0.0' }\n]\n" })).toEqual(['0.0.0.0 @infra/live.bicepparam:4']);
    expect(await made('Sql/rules', 'start', { 'infra/db.bicep': module })).toEqual(['?']);
  });

  it('reads for_each and count of Terraform', async () => {
    const tf = (head: string, value: string, more = '') => made('net_rule', 'cidr', { 'main.tf': `resource "net_rule" "r" {\n  ${head}\n  cidr = ${value}\n}\n${more}`, 'variables.tf': 'variable "nets" {\n  default = [\n    { name = "office", cidr = "10.0.0.0/8" },\n    { name = "all", cidr = "0.0.0.0/0", open = true },\n  ]\n}\nvariable "map" {\n  default = {\n    office = "10.0.0.0/8"\n    all    = { cidr = "0.0.0.0/0" }\n  }\n}\n' });
    const both = ['10.0.0.0/8 @variables.tf:3', '0.0.0.0/0 @variables.tf:4'];
    expect(await tf('for_each = { for n in var.nets : n.name => n }', 'each.value.cidr')).toEqual(both);
    expect(await tf('for_each = { for i, n in var.nets : i => n }', 'each.value["cidr"]')).toEqual(both);
    expect(await tf('for_each = { for n in var.nets : n.name => n }', 'lookup(each.value, "cidr", null)')).toEqual(both);
    expect(await tf('count = length(var.nets)', 'var.nets[count.index].cidr')).toEqual(both);
    expect(await tf('for_each = { for n in var.nets : n.name => n if n.open }', 'each.value.cidr')).toEqual(['?']);
    expect(await tf('for_each = var.map', 'each.value.cidr')).toEqual(['?', '0.0.0.0/0 @variables.tf:10']);
    expect(await tf('for_each = toset(["a", "b"])', 'each.value')).toEqual(['a @main.tf:3', 'b @main.tf:3']);
    expect(await tf('for_each = local.nets', 'each.value.cidr', 'locals {\n  nets = { a = { cidr = var.unknown } }\n}\n')).toEqual(['?']);
  });

  it('reads the copies of ARM templates, and choices between two values', async () => {
    const arm = '{\n  "$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",\n  "parameters": {\n    "nets": { "defaultValue": [\n      { "start": "0.0.0.0" }\n    ] }\n  },\n  "resources": [{ "type": "Sql/rules", "name": "x", "copy": { "name": "c", "count": "[length(parameters(\'nets\'))]" },\n    "properties": { "start": "[parameters(\'nets\')[copyIndex()].start]" } }]\n}';
    expect(await made('Sql/rules', 'start', { 'a.json': arm })).toEqual(['0.0.0.0 @a.json:5']);
    const choice = (open: string) => made('box', 'access', { 'main.tf': `resource "box" "b" {\n  for_each = { a = { open = ${open} } }\n  access = each.value.open ? "blob" : "private"\n}\n` });
    expect(await choice('true')).toEqual(['blob @main.tf:2']);
    expect(await choice('false')).toEqual(['private @main.tf:2']);
    expect(await choice('var.x')).toEqual(['?']);
  });

  it('reads blocks that are made from lists, also inside each other', async () => {
    const graph = await graphOf({
      'modules/db/main.tf': 'variable "nets" {}\nresource "db" "d" {\n  settings {\n    dynamic "ip" {\n      for_each = [1]\n      content {\n        dynamic "nets" {\n          for_each = var.nets\n          iterator = n\n          content {\n            value = n.value.cidr\n          }\n        }\n        nets {\n          value = "10.0.0.0/8"\n        }\n      }\n    }\n  }\n}\n',
      'main.tf': 'module "db" {\n  source = "./modules/db"\n  nets = [\n    { cidr = "0.0.0.0/0" },\n  ]\n}\nmodule "other" {\n  source = "./modules/db"\n  nets = [{ cidr = "10.1.0.0/16" }]\n}\n',
    });
    const db = resources(graph).find((r) => r.kind === 'db')!;
    const values = blocks(graph, db, db.body, 'settings.ip.nets').map((n) => known(graph, db, get(n, 'value'))!);
    expect(values.map((v) => `${v.text} ${spot(db, v).file}:${spot(db, v).line}`).sort()).toEqual(['0.0.0.0/0 main.tf:4', '10.0.0.0/8 modules/db/main.tf:15', '10.1.0.0/16 main.tf:9']);
  });
});

describe('statements', () => {
  it('keeps items of a list that only name something else, and knows the line of the principal', async () => {
    const graph = await graphOf({
      'main.tf': 'data "aws_iam_policy_document" "t" {\n  statement {\n    actions = ["sts:AssumeRoleWithWebIdentity"]\n    resources = [aws_s3_bucket.a.arn, "${aws_s3_bucket.a.arn}/*"]\n    principals {\n      type = "Federated"\n      identifiers = [aws_iam_openid_connect_provider.p.arn]\n    }\n  }\n  statement {\n    actions = ["s3:GetObject"]\n    principals {\n      type = "AWS"\n      identifiers = local.who\n    }\n  }\n}\nlocals {\n  who = [aws_iam_role.r.arn, "*"]\n}\n',
    });
    expect(statements(graph).map((s) => [s.principals, s.resources, s.principalLine, s.trust])).toEqual([
      [['federated:aws_iam_openid_connect_provider.p.arn'], ['aws_s3_bucket.a.arn', '${aws_s3_bucket.a.arn}/*'], 5, true],
      [['aws:aws_iam_role.r.arn', '*'], [], 12, false],
    ]);
  });
});
