module.exports = {
  run: [
    {
      when: "{{exists('app/node_modules')}}",
      method: "fs.rm",
      params: {
        path: "app/node_modules"
      }
    },
    {
      when: "{{exists('data')}}",
      method: "fs.rm",
      params: {
        path: "data"
      }
    }
  ]
}
