# InferMesh on Windows and AWS

Use Node.js 24 and PowerShell in the repository root. No npm dependencies are required. Do not share API keys, the gateway key, the AWS access key, or .env.live. Keep the checkout outside shared or synced folders. The demo is for private access. It is not a public multi-host production cluster.

## 1. Local providers

1. Get a dedicated project key from [Groq](https://console.groq.com/keys). Select a chat model you can access from [Groq models](https://console.groq.com/docs/models), for example `llama-3.1-8b-instant` if available. For cross-provider failover, also create a key in [Google AI Studio](https://aistudio.google.com/apikey) and choose an available [Gemini Flash model ID](https://ai.google.dev/gemini-api/docs/models). Check each provider's billing settings and available quota first.
2. If you already cloned the repo run `git pull --ff-only`. Otherwise run `git clone https://github.com/Harshit-0018/InferMesh.git` and `cd InferMesh`. Check `node -v` and run `npm test`.
3. Run `npm run configure`. Paste each key into its hidden prompt, followed by the model ID when requested. Press Enter to skip an unused provider. Do not include quotes or a models/ prefix for Gemini. The command saves a plaintext, Git-ignored .env.live. Use a private Windows user folder and restrict its file permissions. Existing files are never overwritten.
4. Stop any demo already using port 8080. Run `npm run live` and leave it open. In a second PowerShell terminal in the same folder run `npm run probe`. This sends one small real inference request to each configured provider. It can consume quota or incur charges. Expect one PASS line per provider. A failed attempt also consumes a routing unit. On 502 check the model ID and account permissions. On 503 check provider limits, endpoint reachability and circuit state. A gateway 429 means a local quota was reached.
5. Run `npm run key` privately. Paste only the generated gateway key into Connect at http://127.0.0.1:8080. Send one non-sensitive prompt. Try Stream, then turn it off and use Cache on a repeated public prompt. Report only the provider name, status and request ID if something fails. Stop with Ctrl+C.

The preset allows 10 admissions per minute and 20 provider attempts per UTC day for the personal tenant on that database. Provider weights are equal and ms values express preference order only. Neither counts actual charges. The hosted instance and laptop have separate budgets. Failover may send text to both providers. For private content configure only providers you trust.

## 2. Mumbai demo

### Prepare

- Use an AWS identity authorized for CloudFormation, EC2, IAM role creation and passing, SSM Parameter Store, and Session Manager port forwarding. Use temporary credentials or an existing authorized CLI profile. Install [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) and the [Windows Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/install-plugin-windows.html). Run `aws sts get-caller-identity` locally and verify the account. Do not paste credentials in chat.
- In Billing check remaining credits, eligible services and expiry. Estimate one t3.micro Linux instance, 10 GiB encrypted gp3, one public IPv4 address and data transfer in ap-south-1 with the [AWS calculator](https://calculator.aws/). Review the budget alert. It cannot guarantee a zero bill. Choose one stack only. No existing Blanket Run resources are needed.
- Each build packages just the runtime files into compressed EC2 user data. No GitHub token, provider key or public S3 upload is needed to download source. Templates require a VPC and a public subnet in it with a route to an internet gateway, DNS, and outbound HTTPS. No inbound security group rules are created. The stack creates a dedicated instance role. The EC2 instance needs internet access to fetch Docker and the base image.

### Choose exactly one profile

**Simulation** runs without model credentials. Run `npm run aws:demo` to generate infermesh-simulation.json or use the prebuilt simulation template. Skip the live upload.

**Live** requires a passing local probe first. Use the same AWS account and Mumbai region for the parameter and stack. The following command uploads your entire local provider configuration, including the gateway key, as a SecureString using the default SSM key. Only proceed if you authorize that account to store the credentials. It will not replace an existing parameter. Never paste the file into CloudFormation or user data.

```powershell
aws ssm put-parameter --region ap-south-1 --name /infermesh/demo/live --type SecureString --value file://.env.live --no-overwrite
npm run aws:live
```

Select infermesh-live.json. Credentials are fetched once at boot into a restricted file on encrypted storage. Use a dedicated demo account or project. Redeploy after rotating keys. No chargeable model call occurs on boot.

### Create and verify

1. Optionally validate the selected template with `aws cloudformation validate-template --region ap-south-1 --template-body file://infermesh-simulation.json` (change filename for live). Validation does not launch the stack.
2. In [Mumbai CloudFormation](https://ap-south-1.console.aws.amazon.com/cloudformation/home?region=ap-south-1#/stacks) select Create stack, With new resources, Choose an existing template, Upload a template file. Select the chosen JSON. Name it infermesh-demo. Keep the AMI parameter default and select the VPC and matching public subnet.
3. Review costs, the role and its permissions. Only if acceptable acknowledge IAM resource creation and submit. Wait for CREATE_COMPLETE and copy InstanceId from Outputs. This confirms infrastructure creation only. Allow several more minutes for bootstrap. Session Manager must report the instance online.
4. Stop the local gateway. Replace i-REPLACE with the instance ID in PowerShell and keep the session open.

```powershell
aws ssm start-session --region ap-south-1 --target i-REPLACE --document-name AWS-StartPortForwardingSession --parameters "portNumber=8080,localPortNumber=8080"
```

5. Open http://127.0.0.1:8080/ready and expect ok equal to 1. Open http://127.0.0.1:8080/health and confirm simulation or live. Open http://127.0.0.1:8080. Simulation uses demo-key. For live use `npm run key` in another local terminal and connect. Optionally rerun `npm run probe` through the tunnel for one additional real call per configured provider.
6. If startup failed, open EC2 → Connect → Session Manager. Check `sudo cloud-init status --long`, `sudo docker ps -a`, `sudo docker logs --tail 20 infermesh` and `curl -fsS http://127.0.0.1:8080/ready`. Do not expose port 8080 or print environment files. For an offline instance check network routing, DNS and the instance profile.

### Teardown

End the tunnel with Ctrl+C. Delete only infermesh-demo in CloudFormation and wait for DELETE_COMPLETE. Check that the EC2 instance terminated and its volume was deleted. The initial boot schedules an OS shutdown after 120 minutes. A timer can fail, and a stopped instance can still incur storage charges. It does not delete the stack. Do not rely on it. If you created the dedicated live parameter solely for this demo, remove it after deleting the stack:

```powershell
aws ssm delete-parameter --region ap-south-1 --name /infermesh/demo/live
```

Revoke disposable provider keys and check billing after usage posts. The demo database is on the root volume and is deleted with the stack.
