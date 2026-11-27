module.exports = {
  run: [
    {
      when: "{{exists('.git')}}",
      method: "shell.run",
      params: {
        shell: "bash",
        message: "git pull --ff-only || echo 'git pull skipped (no remote or not fast-forward)'"
      }
    },
    {
      method: "shell.run",
      params: {
        path: "app",
        message: "npm install --omit=dev"
      }
    }
  ]
}
