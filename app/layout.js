import "./globals.css";

export const metadata = {
  title: "Dashboard — Verifica Processo",
  description: "Gasto, transações, CPA, ROAS e receita paga",
  applicationName: "VP Dashboard",
  // Instalado na Tela de Início do iPhone: abre sem a barra do Safari.
  appleWebApp: { capable: true, title: "VP Dashboard", statusBarStyle: "default" },
  formatDetection: { telephone: false },
  // interno: fora dos buscadores (ver também o cabeçalho em next.config.js)
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false, noimageindex: true } },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  // ocupa a tela toda; as margens seguras do iPhone vêm do CSS (env(safe-area-inset-*))
  viewportFit: "cover",
  themeColor: "#f7f8ff",
};

export default function RootLayout({ children }) {
  return (
    <html lang="pt-BR">
      <head>
        {/* O manifest vai com credenciais: o deploy está atrás do login da
            Vercel e, sem o cookie, o iPhone receberia 401 e não instalaria. */}
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
        {/* Fonte da marca. Vem por <link> e não por next/font para o build não
            depender de baixar a fonte. */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Funnel+Display:wght@400;500;600;700&display=swap"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
