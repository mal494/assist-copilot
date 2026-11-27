module.exports = {
  daemon: true,
  run: [
    {
      method: "shell.run",
      params: {
        env: {
          "ASSIST_PORT": "{{port}}",
          "ASSIST_ROOT": "{{cwd}}"
        },
        path: "app",
        message: [
          "node server.js"
        ],
        on: [{
          event: "/(http:\\/\\/[0-9.:]+)/",
          done: true
        }]
      }
    },
    {
      method: "local.set",
      params: {
        url: "{{input.event[1]}}"
      }
    }
  ]
}
