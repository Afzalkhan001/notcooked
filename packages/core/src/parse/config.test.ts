import { describe, expect, it } from 'vitest';
import { get, isTrue, items, type Node, readBicep, readHcl, readJson, readObject, readYaml, str } from './config.js';

const plain = (n: Node | undefined): unknown => (!n ? undefined : n.map ? Object.fromEntries([...n.map].map(([k, v]) => [k, plain(v)])) : n.list ? n.list.map(plain) : n.text);

describe('readYaml', () => {
  it('reads maps, lists, tags, flow style, block text and comments, with lines', () => {
    const [doc] = readYaml(`# a template
Resources:
  Db: # the database
    Type: AWS::RDS::DBInstance
    Properties:
      PubliclyAccessible: true
      Name: !Sub "\${AWS::StackName}-db"
      Groups: [!Ref A, "b # not a comment"]
      Tags:
      - Key: team
        Value: 'it''s ours'
      - { Key: env, Value: prod }
      Script: |
        #!/bin/bash
        echo "a: b"

      After: x:y
`);
    expect(plain(doc)).toEqual({
      Resources: {
        Db: {
          Type: 'AWS::RDS::DBInstance',
          Properties: {
            PubliclyAccessible: 'true',
            Name: '${AWS::StackName}-db',
            Groups: ['!Ref A', 'b # not a comment'],
            Tags: [{ Key: 'team', Value: "it's ours" }, { Key: 'env', Value: 'prod' }],
            Script: '#!/bin/bash\necho "a: b"\n',
            After: 'x:y',
          },
        },
      },
    });
    expect(get(doc, 'Resources.Db.Properties.PubliclyAccessible')!.line).toBe(6);
    expect(get(doc, 'Resources.Db.Properties.Tags.0.Value')!.line).toBe(11);
    expect(get(doc, 'Resources.Db.Properties.Name')!.tag).toBe('Sub');
    expect(isTrue(doc, 'resources.db.properties.publiclyaccessible')).toBe(true);
  });

  it('reads several documents, anchors, nested lists and multi-line flow', () => {
    const docs = readYaml(`kind: A
---
# only a comment
---
base: &base
  image: redis
  ports:
    - "6379:6379"
web:
  <<: *base
  command: ["redis-server",
    "--save", "60"]
  matrix:
    - - 1
      - 2
    - key: v
      other: w
`);
    expect(docs).toHaveLength(2);
    expect(plain(get(docs[1], 'web'))).toEqual({ image: 'redis', ports: ['6379:6379'], command: ['redis-server', '--save', '60'], matrix: [['1', '2'], { key: 'v', other: 'w' }] });
    expect(get(docs[1], 'web.matrix.1.other')!.line).toBe(17);
  });

  it('gets through a Helm template and broken files', () => {
    const [doc] = readYaml(`{{- if .Values.enabled }}
apiVersion: v1
kind: Pod
metadata:
  name: {{ include "app.name" . }}
spec:
  containers:
    - name: app
      {{- with .Values.security }}
      securityContext:
        privileged: true
      {{- end }}
{{- end }}
`);
    expect(str(doc, 'kind')).toBe('Pod');
    expect(isTrue(doc, 'spec.containers.0.securityContext.privileged')).toBe(true);
    for (const bad of ['', ':', '- - -', 'a: [1, 2', 'a: "x', '{', '  a:\n b: 1\n  c', 'a: |\n', '{{ x }}', '\t- a: {b: [', '&a *a', '? x\n: y']) expect(() => readYaml(bad)).not.toThrow();
  });

  it('reads pipeline files with odd keys', () => {
    const [doc] = readYaml(`on:
  pull_request_target:
    types: [opened]
env:
  URL: https://example.com/a#b
jobs:
  build:
    if: \${{ github.event.name == 'x' }}
    steps:
      - uses: actions/checkout@v4
      - name: "Run: it"
        run: npm test -- --grep "a: b"
`);
    expect(str(doc, 'env.URL')).toBe('https://example.com/a#b');
    expect(str(doc, 'jobs.build.steps.1.run')).toBe('npm test -- --grep "a: b"');
    expect(str(doc, 'jobs.build.if')).toContain('github.event.name');
    expect(items(doc, 'jobs.build.steps')).toHaveLength(2);
  });
});

describe('readHcl', () => {
  it('reads blocks, labels, expressions, heredocs and repeated blocks', () => {
    const doc = readHcl(`# comment
resource "aws_security_group" "db" {
  name = "db-\${var.env}" // inline
  ingress {
    from_port   = 5432
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress { from_port = 22 }
  tags = merge(local.tags, { Name = "x" })
  /* block
     comment */
  count = var.enabled ? 1 : 0
}
resource "aws_iam_policy" "p" {
  policy = jsonencode({
    Statement = [{ Effect = "Allow", Action = "*", Resource = "*" }]
  })
}
resource "aws_iam_role" "r" {
  assume_role_policy = <<-EOF
    { "Statement": [] }
  EOF
  name = "after"
}
`);
    const [sg, policy, role] = items(doc, 'resource');
    expect(sg!.tag).toBe('aws_security_group db');
    expect(items(sg, 'ingress').map((i) => str(i, 'from_port'))).toEqual(['5432', '22']);
    expect(get(sg, 'ingress.0.cidr_blocks.0')!.line).toBe(6);
    expect(str(sg, 'count')).toBe('var.enabled ? 1 : 0');
    expect(str(policy, 'policy.Statement.0.Action')).toBe('*');
    expect(get(policy, 'policy')!.tag).toBe('jsonencode');
    expect(str(role, 'assume_role_policy').trim()).toBe('{ "Statement": [] }');
    expect(str(role, 'name')).toBe('after');
  });

  it('notices a key that appears twice', () => {
    const doc = readHcl(`locals {\n  condition = {\n    StringLike = { "a" = "1" }\n    StringLike = { "b" = "2" }\n  }\n}\n`);
    expect(get(doc, 'locals.condition')!.repeated).toEqual([{ key: 'StringLike', line: 4 }]);
  });

  it('never throws or hangs', () => {
    for (const bad of ['', '{', 'a = ', 'resource "x', 'a = [1,', 'a = <<EOF\nx', '}}}', 'x = "${foo("', 'a b c', '= = =', 'merge(']) expect(() => readHcl(bad)).not.toThrow();
  });
});

describe('readJson and readBicep', () => {
  it('keeps the lines of JSON', () => {
    const doc = readJson('{\n  "a": { "b": [1, { "c": "x" }] },\n  "d": false\n}');
    expect(plain(doc)).toEqual({ a: { b: ['1', { c: 'x' }] }, d: 'false' });
    expect(get(doc, 'd')!.line).toBe(3);
  });

  it('reads Bicep resources', () => {
    const [store, rule] = readBicep(`param location string
resource store 'Microsoft.Storage/storageAccounts@2023-01-01' = {
  name: 'st\${uniqueString(resourceGroup().id)}'
  location: location
  properties: {
    allowBlobPublicAccess: true // open
    networkAcls: { defaultAction: 'Allow' }
  }
}
resource old 'Microsoft.Sql/servers@2022-05-01' existing = {
  name: 'old'
}
resource rule 'Microsoft.Network/networkSecurityGroups@2023-05-01' = if (open) {
  properties: {
    securityRules: [
      {
        name: 'ssh'
        properties: { access: 'Allow', destinationPortRange: '22', sourceAddressPrefix: '*' }
      }
    ]
  }
}
`);
    expect(store!.type).toBe('Microsoft.Storage/storageAccounts');
    expect(get(store!.body, 'properties.allowBlobPublicAccess')).toMatchObject({ text: 'true', line: 6 });
    expect(rule!.name).toBe('rule');
    expect(str(rule!.body, 'properties.securityRules.0.properties.destinationPortRange')).toBe('22');
  });

  it('reads the short form of TypeScript objects', () => {
    const o = readObject('{ where: { userId, kind: 1, ...rest }, take }', 0, 1);
    expect([str(o, 'where.userId'), str(o, 'where.kind'), str(o, 'take'), [...get(o, 'where')!.map!.keys()].join()]).toEqual(['userId', '1', 'take', 'userId,kind']);
    expect(str(readObject('{\n  a,\n  b\n}', 0, 1), 'b')).toBe('b');
  });
});
