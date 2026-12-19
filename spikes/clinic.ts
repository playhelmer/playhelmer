import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

const host = '127.0.0.1'
const port = 18765
export const origin = 'http://' + host + ':' + port
export const owner = { firstName: 'Mina', lastName: 'Helmerwick', address: '42 Test Lane',
  city: 'Sampletown', telephone: '2025550142' }

export async function clinic(timeout = 90000) {
  const jar = process.env.PETCLINIC_JAR
  if (!jar || !process.env.JAVA_HOME) throw Error('Set PETCLINIC_JAR and JAVA_HOME (17)')
  const socket = createServer().listen(port, host)
  await once(socket, 'listening')
  await new Promise<void>(resolve => socket.close(() => resolve()))
  const child = spawn(process.env.JAVA_HOME + '/bin/java', [
    '-XX:TieredStopAtLevel=1', '-Duser.language=en', '-jar', jar, '--server.address=' + host, '--server.port=' + port,
    ...(process.env.COOKIE_ONLY === '1' ? ['--server.servlet.session.tracking-modes=cookie'] : []),
    '--spring.datasource.url=jdbc:h2:mem:spike', '--spring.config.location=classpath:/'
  ], { env: { LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'inherit'] })
  let log = ''
  child.stdout.on('data', chunk => { log += chunk })
  const closed = new Promise(resolve => child.once('close', resolve))
  child.on('error', e => { log += e.message })
  async function stop() {
    child.kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    await closed
    clearTimeout(timer)
    console.log('stopped', child.pid)
  }
  const signal = AbortSignal.timeout(timeout)
  try {
    while (!signal.aborted) {
      if (!child.pid || child.exitCode !== null || child.signalCode) throw Error(log.slice(-1500))
      if (log.includes('Started PetClinicApplication') && log.includes('jdbc:h2:mem:spike')) {
        const response = await fetch(origin + '/owners/find', { signal, redirect: 'error' })
        if (response.ok && (await response.text()).includes('search-owner-form')) return { stop }
      }
      await delay(100)
    }
    throw Error('startup deadline ' + log.slice(-500))
  } catch (error) {
    await stop()
    throw error
  }
}
