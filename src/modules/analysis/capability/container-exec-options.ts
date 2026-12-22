// The options that may stand between `docker`, `podman`, `docker-compose` or `kubectl` and the command its `exec` runs, from the help and manual of each tool.

/** What an option means for an `exec`: one that takes a value, in its word or
 *  as the next one, a flag that takes the place of the container's name, or
 *  another flag. */
type OptionEffect = "value" | "names-container" | "none";

export type OptionTable = ReadonlyMap<string, OptionEffect>;

export interface ExecTool {
  /** Between the program and its subcommand. */
  global: OptionTable;
  /** The words that may stand before `exec`, each with the tool it leads to. */
  groups?: ReadonlyMap<string, ExecTool>;
  exec: OptionTable;
  /** `exec` also takes options after the container's name. */
  interspersed?: true;
}

function options(
  valued: string,
  flags: string,
  exec: ReadonlyArray<[string, OptionEffect]> = [],
): OptionTable {
  const as = (list: string, effect: OptionEffect): [string, OptionEffect][] =>
    list.split(/\s+/).map((option) => [option, effect]);
  return new Map([...as(valued, "value"), ...as(flags, "none"), ...exec]);
}

const ENGINE_FLAGS = "-i --interactive -d --detach -t --tty --privileged";

const COMPOSE: ExecTool = {
  global: options(
    `-f --file -p --project-name --ansi --env-file --parallel --profile
     --progress --project-directory`,
    "--all-resources --compatibility --dry-run",
  ),
  exec: options(
    "-e --env -u --user -w --workdir --index",
    `${ENGINE_FLAGS} -T --no-tty --no-TTY --dry-run`,
  ),
};

const DOCKER_EXEC = options(
  "-e --env --env-file -u --user -w --workdir --detach-keys",
  ENGINE_FLAGS,
);

const PODMAN_EXEC = options(
  `-e --env --env-file -u --user -w --workdir --detach-keys --cidfile
   --preserve-fd --preserve-fds`,
  `${ENGINE_FLAGS} --no-session`,
  [
    ["-l", "names-container"],
    ["--latest", "names-container"],
  ],
);

/** `kubectl options`: every subcommand takes them too. */
const KUBECTL_VALUED = `--as --as-group --as-uid --as-user-extra --cache-dir
  --certificate-authority --client-certificate --client-key --cluster --context
  --kubeconfig --kuberc --log-flush-frequency -n --namespace --password
  --profile --profile-output --request-timeout -s --server --tls-server-name
  --token --user --username -v --v --vmodule`;
const KUBECTL_FLAGS = `--disable-compression --insecure-skip-tls-verify
  --match-server-version --warnings-as-errors`;

/** By program. */
export const EXEC_TOOLS: ReadonlyMap<string, ExecTool> = new Map<
  string,
  ExecTool
>([
  ["docker-compose", COMPOSE],
  [
    "docker",
    {
      global: options(
        `--config -c --context -H --host -l --log-level --tlscacert --tlscert
         --tlskey`,
        "-D --debug --tls --tlsverify",
      ),
      groups: new Map([
        ["compose", COMPOSE],
        ["container", { global: new Map(), exec: DOCKER_EXEC }],
      ]),
      exec: DOCKER_EXEC,
    },
  ],
  [
    "podman",
    {
      global: options(
        `--cdi-spec-dir --cgroup-manager --config --conmon -c --connection
         --events-backend --hooks-dir --identity --imagestore --log-level
         --module --network-config-dir --out --root --runroot --runtime
         --runtime-flag --ssh --storage-driver --storage-opt --tls-ca --tls-cert
         --tls-details --tls-key --tmpdir --url --volumepath`,
        "-r --remote --syslog --transient-store",
      ),
      groups: new Map([
        ["container", { global: new Map(), exec: PODMAN_EXEC }],
      ]),
      exec: PODMAN_EXEC,
    },
  ],
  [
    "kubectl",
    {
      global: options(KUBECTL_VALUED, KUBECTL_FLAGS),
      exec: options(
        `${KUBECTL_VALUED} -c --container -f --filename --pod-running-timeout`,
        `${KUBECTL_FLAGS} -i --stdin -t --tty -q --quiet`,
      ),
      interspersed: true,
    },
  ],
]);
