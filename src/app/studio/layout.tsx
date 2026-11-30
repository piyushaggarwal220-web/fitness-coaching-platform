import localFont from 'next/font/local'

// Self-hosted (variable font, latin subset) so builds do not depend on fetching Google Fonts.
const inter = localFont({
  src: '../../fonts/inter-latin-wght-normal.woff2',
  weight: '100 900',
  display: 'swap',
  variable: '--st-inter',
})

export default function StudioLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={inter.variable}>
      <link
        rel="stylesheet"
        href="https://api.fontshare.com/v2/css?f[]=general-sans@500,600,700&display=swap"
      />
      {children}
    </div>
  )
}
