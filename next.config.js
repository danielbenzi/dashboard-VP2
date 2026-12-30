/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    // O `pg` tem uma dependência OPCIONAL (`pg-native`) que não é instalada. O
    // webpack tenta resolver mesmo assim e quebra o build. Marcando como
    // external, o pacote é carregado em runtime pelo Node e não passa pelo
    // bundler.
    serverComponentsExternalPackages: ["pg"],
  },
  // Dashboard interno: nenhum buscador deve indexar, em nenhuma rota (páginas,
  // API e arquivos). Não há robots.txt com Disallow de propósito: ele impediria
  // o buscador de ler este aviso e o endereço poderia continuar listado.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, nosnippet, noimageindex" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
