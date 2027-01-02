import {Duplex} from 'node:stream'
import {Agent} from 'node:https'
import {connect} from 'node:tls'

export function tunnelAgent(exchange){
 const agent=new Agent({keepAlive:false,maxSockets:1})
 let used=false
 agent.createConnection=()=>{
  if(used)throw Error('禁止重复连接')
  used=true
  let seq=0,running=false
  const queue=[]
  const wire=new Duplex({
   read(){},
   write(chunk,encoding,done){
    queue.push(Buffer.from(chunk));done()
    if(!running)void pump()
   }
  })
  async function pump(){
   running=true
   try{
    while(!wire.destroyed){
     const data=Buffer.concat(queue.splice(0)).toString('base64')
     const reply=await exchange({op:'tls',seq:seq++,data})
     if(reply.data)wire.push(Buffer.from(reply.data,'base64'))
     if(reply.end){wire.push(null);break}
    }
   }catch{wire.destroy(Error('专用代理中断'))}
  }
  const socket=connect({socket:wire,servername:'api.openai.com',rejectUnauthorized:true,ALPNProtocols:['http/1.1']})
  socket.once('close',()=>wire.destroy())
  return socket
 }
 return agent
}
