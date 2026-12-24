import app from './app.js'
import { warnIncompleteEmail } from './lib/mail.js'
import { recoverAbandonedMail } from './lib/pending-mail.js'

const PORT = process.env.PORT || 3001

app.listen(PORT, () => {
  warnIncompleteEmail()
  recoverAbandonedMail()
  console.log(`Server running on http://localhost:${PORT}`)
  console.log(`Health check: http://localhost:${PORT}/api/health`)
})

