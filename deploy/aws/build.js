// Builds a self-contained CloudFormation template locally. No network or cloud calls.
import {gzipSync} from 'node:zlib'
import {readFileSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('../../',import.meta.url)))
const mode=process.argv[2]||'simulation'
if(!['simulation','live'].includes(mode))throw Error('Choose simulation or live')
const files=['Dockerfile','.dockerignore','package.json','server.js','state.js','routing.js','snapshot.js','semantic.js','index.html']
const archive=execFileSync('tar',['-cf','-',...files])
const boot=readFileSync('deploy/aws/boot.sh','utf8').replace(/\r/g,'').replace('__ARCHIVE__',gzipSync(archive,{level:9}).toString('base64')).replace('__MODE__',mode)
const compressed=gzipSync(boot,{level:9})
if(compressed.length>16384)throw Error('EC2 user data exceeds 16 KiB')
const ref=Ref=>({Ref})
const resource=(Type,Properties)=>({Type:'AWS::'+Type,Properties})
const statement=[{
 Effect:'Allow',Resource:'*',Action:['ssm:UpdateInstanceInformation','ssmmessages:CreateControlChannel','ssmmessages:CreateDataChannel','ssmmessages:OpenControlChannel','ssmmessages:OpenDataChannel']
}]
if(mode==='live')statement.push({Effect:'Allow',Action:'ssm:GetParameter',Resource:{'Fn::Sub':'arn:aws:ssm:ap-south-1:${AWS::AccountId}:parameter/infermesh/demo/live'}})
const template={
 AWSTemplateFormatVersion:'2010-09-09',
 Description:'InferMesh '+mode+' demo in Mumbai. One EC2 t3.micro, 10 GiB gp3, outbound IPv4. Remove stack after use.',
 Parameters:{
  VpcId:{Type:'AWS::EC2::VPC::Id'},
  SubnetId:{Type:'AWS::EC2::Subnet::Id',Description:'Public subnet in the selected VPC with an internet gateway route'},
  Image:{Type:'AWS::SSM::Parameter::Value<AWS::EC2::Image::Id>',Default:'/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64'}
 },
 Resources:{
  Role:resource('IAM::Role',{AssumeRolePolicyDocument:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'ec2.amazonaws.com'},Action:'sts:AssumeRole'}]},Policies:[{PolicyName:'InferMeshSession',PolicyDocument:{Version:'2012-10-17',Statement:statement}}]}),
  Profile:resource('IAM::InstanceProfile',{Roles:[ref('Role')]}),
  Firewall:resource('EC2::SecurityGroup',{GroupDescription:'InferMesh outbound HTTPS only',VpcId:ref('VpcId'),SecurityGroupEgress:[{IpProtocol:'tcp',FromPort:443,ToPort:443,CidrIp:'0.0.0.0/0'}]}),
  Gateway:resource('EC2::Instance',{
   ImageId:ref('Image'),InstanceType:'t3.micro',IamInstanceProfile:ref('Profile'),CreditSpecification:{CPUCredits:'standard'},
   MetadataOptions:{HttpTokens:'required',HttpPutResponseHopLimit:1},
   InstanceInitiatedShutdownBehavior:'stop',
   NetworkInterfaces:[{DeviceIndex:'0',AssociatePublicIpAddress:true,DeleteOnTermination:true,SubnetId:ref('SubnetId'),GroupSet:[ref('Firewall')]}],
   BlockDeviceMappings:[{DeviceName:'/dev/xvda',Ebs:{VolumeType:'gp3',VolumeSize:10,Encrypted:true,DeleteOnTermination:true}}],
   Tags:[{Key:'Name',Value:'InferMesh-'+mode}],
   UserData:compressed.toString('base64')
  })
 },
 Outputs:{InstanceId:{Value:ref('Gateway')}}
}
const output='infermesh-'+mode+'.json'
const data=JSON.stringify(template,null,2)
if(Buffer.byteLength(data)>51200)throw Error('Template too large')
writeFileSync(output,data)
console.log(output,compressed.length,'bytes compressed. No resources created.')
