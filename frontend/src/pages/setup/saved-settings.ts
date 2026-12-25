/** The wizard's form values from GET /setup/summary. */
type Saved = Record<string, unknown> | undefined
const text = (saved: Saved, key: string, fallback = '') => String(saved?.[key] || fallback)

export const savedChurch = (church: Saved) => ({
  churchName: text(church, 'name'),
  address: text(church, 'address'),
  city: text(church, 'city'),
  state: text(church, 'state'),
  zip: text(church, 'zip'),
  phone: text(church, 'phone'),
  website: text(church, 'website'),
  timezone: text(church, 'timezone', 'America/New_York'),
  currency: text(church, 'currency', 'USD'),
})

export const savedBranding = (branding: Saved) => ({
  primaryColor: text(branding, 'primary_color', '#2563EB'),
  tagline: text(branding, 'tagline'),
})

// Passwords and keys are never sent to the browser, so those fields stay blank.
export const savedEmail = (email: Saved) => ({
  emailProvider: text(email, 'provider', 'none') as 'none' | 'smtp' | 'sendgrid',
  smtpHost: text(email, 'smtp_host'),
  smtpPort: Number(email?.smtp_port) || 587,
  smtpUser: text(email, 'smtp_user'),
  smtpPassword: '',
  sendgridApiKey: '',
  fromEmail: text(email, 'from_email'),
  fromName: text(email, 'from_name'),
})
