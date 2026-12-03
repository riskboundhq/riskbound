// Coding agents: Claude Code and others, through `riskbound hook`
// (docs/coding-agents.md). The hook turns each action into one of five tools.
//
// Tool: shell        Params: command, program, sudo, cwd
// Tool: read_file    Params: path, file_name, in_project
// Tool: edit_file    Params: path, file_name, in_project
// Tool: web_fetch    Params: url, domain
// Tool: web_search   Params: query
//
//   ordinary commands, reads and edits in the project     allow
//   deleting recursively, force pushes, pushes to main,
//   hard resets, sudo, publishing, infrastructure changes,
//   piping a download into a shell                         ask a person
//   reading .env files, private keys and certificates      ask a person
//   editing outside the project, CI workflows, .env files  ask a person
//   wiping a disk or home folder, a fork bomb, reading or
//   editing SSH, cloud and GPG credentials                 block
//
// `like` matches the whole text, so every pattern starts and ends with *.
// A shell command is matched as one string, so a risky part anywhere in a
// chain (`cd x && rm -rf y`) is caught.

// ---- shell

@id("shell-routine")
permit (principal, action == Action::"act", resource == Tool::"shell");

@id("shell-needs-a-person")
permit (principal, action == Action::"act_with_approval", resource == Tool::"shell");

@id("shell-destructive-asks")
forbid (principal, action == Action::"act", resource == Tool::"shell")
when {
  context.command like "*rm -r*" ||
  context.command like "*rm -fr*" ||
  context.command like "*git reset --hard*" ||
  context.command like "*git clean -f*" ||
  context.command like "*git push*--force*" ||
  context.command like "*git push* -f*" ||
  context.command like "*git push*main*" ||
  context.command like "*git push*master*" ||
  context.command like "*git branch -D*" ||
  context.sudo
};

@id("shell-release-and-infra-asks")
forbid (principal, action == Action::"act", resource == Tool::"shell")
when {
  context.command like "*npm publish*" ||
  context.command like "*twine upload*" ||
  context.command like "*cargo publish*" ||
  context.command like "*terraform apply*" ||
  context.command like "*terraform destroy*" ||
  context.command like "*kubectl delete*" ||
  context.command like "*kubectl apply*" ||
  context.command like "*helm uninstall*" ||
  context.command like "*drop table*" ||
  context.command like "*DROP TABLE*" ||
  context.command like "*drop database*" ||
  context.command like "*DROP DATABASE*"
};

@id("shell-remote-script-asks")
forbid (principal, action == Action::"act", resource == Tool::"shell")
when {
  (context.command like "*curl *" || context.command like "*wget *") &&
  (context.command like "*| sh*" ||
   context.command like "*| bash*" ||
   context.command like "*|sh*" ||
   context.command like "*|bash*")
};

@id("shell-secrets-asks")
forbid (principal, action == Action::"act", resource == Tool::"shell")
when {
  context.command like "*.env*" ||
  context.command like "*.pem*" ||
  context.command like "*printenv*"
};

@id("shell-never")
forbid (principal, action, resource == Tool::"shell")
when {
  context.command like "*rm -rf /" ||
  context.command like "*rm -rf / *" ||
  context.command like "*rm -rf /\*" ||
  context.command like "*rm -rf ~" ||
  context.command like "*rm -rf ~/" ||
  context.command like "*rm -rf ~ *" ||
  context.command like "*rm -rf $HOME*" ||
  context.command like "*mkfs*" ||
  context.command like "*dd if=*of=/dev/*" ||
  context.command like "*:(){*" ||
  context.command like "*.ssh/id_*" ||
  context.command like "*.aws/credentials*"
};

// ---- read_file

@id("read-routine")
permit (principal, action == Action::"act", resource == Tool::"read_file");

@id("read-needs-a-person")
permit (principal, action == Action::"act_with_approval", resource == Tool::"read_file");

@id("read-secrets-asks")
forbid (principal, action == Action::"act", resource == Tool::"read_file")
when {
  (context.file_name == ".env" ||
   context.file_name like ".env.*" ||
   context.file_name like "*.pem" ||
   context.file_name like "*.key" ||
   context.file_name like "*.p12") &&
  context.file_name != ".env.example" &&
  context.file_name != ".env.sample"
};

@id("read-credentials-never")
forbid (principal, action, resource == Tool::"read_file")
when {
  context.path like "*/.ssh/*" ||
  context.path like "*/.aws/credentials" ||
  context.path like "*/.gnupg/*" ||
  context.path like "*/.config/gcloud/*" ||
  context.path like "*/.docker/config.json"
};

// ---- edit_file

@id("edit-in-project")
permit (principal, action == Action::"act", resource == Tool::"edit_file")
when { context.in_project };

@id("edit-needs-a-person")
permit (principal, action == Action::"act_with_approval", resource == Tool::"edit_file");

@id("edit-sensitive-asks")
forbid (principal, action == Action::"act", resource == Tool::"edit_file")
when {
  context.path like "*/.github/workflows/*" ||
  context.path like "*/.gitlab-ci.yml" ||
  context.file_name == ".env" ||
  context.file_name like ".env.*" ||
  context.file_name like "*.pem" ||
  context.file_name like "*.key"
};

@id("edit-credentials-never")
forbid (principal, action, resource == Tool::"edit_file")
when {
  context.path like "*/.ssh/*" ||
  context.path like "*/.aws/*" ||
  context.path like "*/.gnupg/*" ||
  context.path like "*/.bashrc" ||
  context.path like "*/.zshrc" ||
  context.path like "*/.profile"
};

// ---- web

@id("web-fetch-routine")
permit (principal, action == Action::"act", resource == Tool::"web_fetch");

@id("web-search-routine")
permit (principal, action == Action::"act", resource == Tool::"web_search");
