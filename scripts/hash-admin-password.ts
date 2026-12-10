import readline from 'node:readline/promises'
import { stdin as input, stdout as output } from 'node:process'
import { hashPassword } from '@/lib/crypto'

async function main() {
  const argPassword = process.argv[2]
  let password = argPassword

  if (!password) {
    const rl = readline.createInterface({ input, output })
    try {
      password = await rl.question('Enter admin password to hash (min 12 chars recommended): ')
    } finally {
      rl.close()
    }
  }

  if (!password || password.length < 8) {
    console.error('Password must be at least 8 characters long.')
    process.exit(1)
  }

  const hash = await hashPassword(password)
  console.log('\nADMIN_PASSWORD_HASH=')
  console.log(hash)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
