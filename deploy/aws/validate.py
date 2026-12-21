"""Offline package integrity checks. Run after building both profiles."""
import base64, gzip, io, json, pathlib, subprocess, tarfile
for mode in ['live','simulation']:
    raw = pathlib.Path('infermesh-'+mode+'.json').read_text()
    template = json.loads(raw)
    resources = template['Resources']
    ec2 = resources['Gateway']['Properties']
    assert 'SecurityGroupIngress' not in resources['Firewall']['Properties']
    assert ec2['BlockDeviceMappings'][0]['Ebs']['DeleteOnTermination']
    assert ('ssm:GetParameter' in raw) == (mode == 'live')
    blob = base64.b64decode(ec2['UserData'], validate=True)
    assert len(blob) <= 16384
    script = gzip.decompress(blob).decode()
    subprocess.run(['bash','-n'],input=script,text=True,check=True)
    archive = base64.b64decode(script.split("echo '")[1].split("'")[0])
    with tarfile.open(fileobj=io.BytesIO(archive)) as source:
        assert set(source.getnames()) == set('Dockerfile .dockerignore package.json server.js state.js routing.js snapshot.js semantic.js index.html'.split())
        for member in source:
            assert member.isfile()
            assert source.extractfile(member).read() == pathlib.Path(member.name).read_bytes()
    print(mode,'passed package, bootstrap syntax and static checks')
