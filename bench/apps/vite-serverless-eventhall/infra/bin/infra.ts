import * as cdk from "aws-cdk-lib";
import { BoxOfficeStack } from "../lib/boxoffice-stack";

const app = new cdk.App();

new BoxOfficeStack(app, "MarloweBoxOffice", {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: "eu-west-1" },
  siteCertificateArn: app.node.getContext("siteCertificateArn"),
  sshKeyName: app.node.getContext("sshKeyName"),
});
