import "./globals.css";

export const metadata = {
  title: "Dashboard — Verifica Processo",
  description: "Gasto, transações, CPA, ROAS e receita paga",
};

export default function RootLayout({ children }) {
  return (
    <html lang="pt-BR">
      <head>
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
