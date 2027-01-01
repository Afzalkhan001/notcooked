// One view of everything that describes servers and clouds: Terraform, CloudFormation, SAM, Serverless, Bicep, ARM, CDK,
// Pulumi, Kubernetes, compose files, pipelines and the commands in scripts. Rules ask here and do not read formats themselves.
export * from './infra/commands.js';
export * from './infra/containers.js';
export * from './infra/policies.js';
export { isPractice, type Resource, resources } from './infra/read.js';
export * from './infra/values.js';
