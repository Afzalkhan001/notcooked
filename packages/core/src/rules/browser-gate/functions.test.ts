// browser-only-admin: pages in front of functions that only a template of the cloud gives an address.
import { afterAll, describe, it } from 'vitest';
import { checkMarked, cleanupProjects } from '../../test-helpers.js';

afterAll(cleanupProjects);

const check = (files: Record<string, string>) => checkMarked('browser-only-admin', { 'package.json': '{"dependencies":{"react":"19.0.0","react-router-dom":"7.0.0","vite":"7.0.0"}}', ...files });
const cases = (all: Record<string, Record<string, string>>) => {
  for (const [name, files] of Object.entries(all)) it(name, () => check(files));
};

const site = (mark: string) => ({
  'web/src/App.jsx': `import { Navigate, Route, Routes } from 'react-router-dom';
import { Refunds } from './Refunds';
import { useMe } from './me';
function Team({ children }) {
  const me = useMe();
  return me?.groups?.includes('team') ? children : <Navigate to="/" />;${mark}
}
export default () => <Routes><Route path="/" element={<p>Hello</p>} /><Route path="/admin/refunds" element={<Team><Refunds /></Team>} /></Routes>;
`,
  'web/src/me.js': `import { useContext } from 'react';\nexport const useMe = () => useContext(Me);\n`,
  'web/src/Refunds.jsx': `export function Refunds() {
  const pay = (id) => fetch(\`\${import.meta.env.VITE_API}/admin/refunds/\${id}\`, { method: 'POST' });
  return <button onClick={() => pay('1')}>Pay back</button>;
}
`,
});

const serverless = (event: string) => `service: refunds
provider:
  name: aws
functions:
  payBack:
    handler: src/refunds.payBack
    events:
${event}
`;
const HTTP_API = `      - httpApi:\n          method: POST\n          path: /admin/refunds/{id}\n          authorizer:\n            name: customers`;
const REST = `      - http:\n          path: admin/refunds/{id}\n          method: post\n          authorizer: arn:aws:cognito-idp:eu-west-1:1:userpool/x`;
const OPEN = `      - httpApi: POST /admin/refunds/{id}`;

const handler = (ask: string) => `import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { caller } from './caller.js';
export const payBack = async (event) => {
  ${ask}
  await db.send(new UpdateCommand({ TableName: 'refunds', Key: { id: event.pathParameters.id }, UpdateExpression: 'set paid = :yes' }));
  return { statusCode: 204 };
};
`;
const CALLER = `export function caller(event) {
  const claims = event.requestContext.authorizer?.jwt?.claims;
  if (!claims?.sub) throw new Refused(401);
  return { id: claims.sub, groups: String(claims['cognito:groups']).split(' ') };
}
export function teamMember(event) {
  const me = caller(event);
  if (!me.groups.includes('team')) throw new Refused(403);
  return me;
}
`;

const sam = (events: string) => `AWSTemplateFormatVersion: '2010-09-09'
Transform: AWS::Serverless-2016-10-31
Resources:
  PayBack:
    Type: AWS::Serverless::Function
    Properties:
      CodeUri: refunds/
      Handler: app.pay_back
      Runtime: python3.13
      Events:
        Pay:
${events}
`;
const SAM_API = `          Type: Api
          Properties:
            Path: /admin/refunds/{id}
            Method: post
            Auth:
              Authorizer: Customers`;
const python = (ask: string) => `import boto3
table = boto3.resource("dynamodb").Table("refunds")

def pay_back(event, context):
    claims = event["requestContext"]["authorizer"]["claims"]
${ask}    table.update_item(Key={"id": event["pathParameters"]["id"]}, UpdateExpression="set paid = :y", ExpressionAttributeValues={":y": True})
    return {"statusCode": 204}
`;

describe('functions in the cloud behind a page for the team', () => {
  cases({
    'Serverless Framework, an account is enough': { ...site(' // BUG'), 'api/serverless.yml': serverless(HTTP_API), 'api/src/refunds.js': handler('const me = caller(event);'), 'api/src/caller.js': CALLER },
    'the older kind of address': { ...site(' // BUG'), 'api/serverless.yml': serverless(REST), 'api/src/refunds.js': handler(''), 'api/src/caller.js': CALLER },
    'without any login': { ...site(' // BUG'), 'api/serverless.yml': serverless(OPEN), 'api/src/refunds.js': handler(''), 'api/src/caller.js': CALLER },
    'SAM and Python': { ...site(' // BUG'), 'api/template.yaml': sam(SAM_API), 'api/refunds/app.py': python('') },
    // The same with a check of the group, or with one that cannot be seen from here.
    'a check of the group in a helper': { ...site(''), 'api/serverless.yml': serverless(HTTP_API), 'api/src/refunds.js': handler('teamMember(event);'), 'api/src/caller.js': CALLER },
    'a check of the group in Python': { ...site(''), 'api/template.yaml': sam(SAM_API), 'api/refunds/app.py': python(`    if "team" not in claims.get("cognito:groups", ""):\n        return {"statusCode": 403}\n`) },
    'an authorizer of its own, which may ask for the group': { ...site(''), 'api/serverless.yml': serverless(REST.replace(/arn.*$/, 'teamOnly')), 'api/src/refunds.js': handler(''), 'api/src/caller.js': CALLER },
    'another address': { ...site(''), 'api/serverless.yml': serverless(HTTP_API.replace('/admin/refunds', '/refunds/mine')), 'api/src/refunds.js': handler(''), 'api/src/caller.js': CALLER },
  });
});
