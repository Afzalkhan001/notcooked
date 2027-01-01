module.exports = {
  apps: [
    {
      name: "boxoffice",
      cwd: "/srv/boxoffice",
      script: "src/server.js",
      node_args: "--env-file=.env",
      instances: 1,
      max_memory_restart: "400M",
      time: true,
      env: {
        NODE_ENV: "production",
        HOST: "127.0.0.1",
        PORT: 4100,
        PUBLIC_URL: "https://boxoffice.marlowehalls.example",
        REPORT_DIR: "/var/lib/boxoffice/reports",
        TERMINAL_URL: "https://terminals.paylane.example/v1",
        TERMINAL_KEY: "Velvet-Curtain-8820",
      },
    },
  ],
};
