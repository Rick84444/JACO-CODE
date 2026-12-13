import {readFileSync,writeFileSync} from 'node:fs';
import {createHmac,randomBytes,publicEncrypt,constants} from 'node:crypto';
import path from 'node:path';
const [pub, dir] = process.argv.slice(2);
const secret=randomBytes(32).toString('hex');
writeFileSync(path.join(dir,'stage-secrets.json'),JSON.stringify({SESSION_SECRET:secret,LINK_SIGNING_KEY:randomBytes(32).toString('hex')}),{mode:0o600});
const body=Buffer.from(JSON.stringify({sub:'isolated-stage-581-'+randomBytes(8).toString('hex'),email:'probe@example.invalid',name:'Staging',exp:Math.floor(Date.now()/1000)+1200})).toString('base64url');
const cookie='jaco_session='+body+'.'+createHmac('sha256',secret).update(body).digest('base64url');
writeFileSync(path.join(dir,'probe-session.enc'),publicEncrypt({key:readFileSync(pub),oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(cookie)));
