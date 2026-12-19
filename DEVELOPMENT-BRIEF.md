# openUnity developer brief

Review date: 2026-12-19. Baseline: `f131c36`, package version 0.0.0.

## Goal and scope

Phase A focuses on editing a scene in the running VRoom application through natural language. A user should be able to describe their intent and have openUnity select, place, move, rotate or remove furniture in the correct apartment, with the scene checked afterwards.

Phase 2 will expand openUnity into a broader 3D ITKP development agent. Engine packages, constructors, gameplay programming and other Unity projects belong to that later phase.

The openUnity developer owns VRoom behavior, scene interaction, domain knowledge and verification. The AI ITKP developer owns common model discovery, routing, task planning, distributed inference and task lifecycle. Phase A can progress on the existing single-provider implementation while the shared layer is being developed.

## Current implementation

| Area | Status and evidence |
| --- | --- |
| Model providers | Ollama by default or Claude. One provider is selected for the CLI process. See `src/agent.ts`, `src/options.ts` and `src/config.ts`. |
| Agent execution | The shared `@wawjs/ai-core` handles conversations, projects, session files, permissions and streaming. `src/cli.ts` starts the terminal or HTTP API on port 53013. |
| VRoom integration | `src/vroom.ts` talks to `ApartmentWallBuilder` in the running Unity Editor. Tools list and open projects, list the catalogue and furniture, place, move, rotate, remove and tidy furniture. Placement depends on a ready VRoom scene in Play Mode. |
| VRoom mode | `OPEN_UNITY_VROOM_ONLY=1` omits general Unity, Assetra and workspace tools and trusts the `vroom.*` tools. Firebase may still be enabled by configuration. Existing VRoom permissions need to be documented and verified for destructive and project-changing actions. |
| Vision | A separate Ollama vision model labels catalogue photographs and caches the result in `~/.open-unity/vision-labels.json`. This is one specialized inference path with a configured model, without a common model registry or routing policy. |
| Speech | An optional offline Whisper service in `stt/` starts with `--serve` when its dependencies are installed. Voice input and scene execution are separate processes. |
| Other integrations | General Unity, Assetra, Firebase and workspace tools already exist outside VRoom mode. They are available for later development. |
| Planning | The model and tools run in the shared agent loop. There is no structured VRoom task decomposition or model delegation comparable to a persistent task plan. |
| Verification | All 19 existing automated CLI tests passed on the reviewed commit. They establish scripted agent and HTTP behavior, including approval for a general Unity write. Live VRoom, speech and vision behavior and the full VRoom-only permission policy still need targeted verification. |

## Phase A. VRoom scene editing

### 1. Establish reliable scene operations

- [ ] Verify every VRoom tool against a real running project. Cover project selection, catalogue lookup, existing furniture, placement, movement, rotation, removal and tidy.
- [ ] Identify the target apartment, room and furniture before changing the scene. Use real identifiers, positions and catalogue results, and ask for clarification when the target is genuinely ambiguous.
- [ ] Define a clear interaction policy with the VRoom product owner for normal editing, deletion and opening another project. Test `VROOM_ONLY` with that policy and ensure optional Firebase access is explicitly configured.
- [ ] Check the resulting scene after each meaningful change and report actual outcomes from the tool. Treat timeouts, collisions, unsuccessful downloads and VRoom's `ask:` responses as incomplete actions.
- [ ] Make retries safe. If an operation times out after reaching Unity, read the scene before retrying to avoid duplicate furniture or repeated destructive actions.
- [ ] Ensure concurrent requests cannot modify the same apartment simultaneously. VRoom operations currently use shared Editor state and a `RemoteStatus` response. Schedule writes on the specific scene host.

### 2. Improve understanding and planning

- [ ] Keep the VRoom furniture skill, prompts and rules consistent with the tool capabilities. Cover project, room, furniture catalogue, coordinates, rotation, collisions and multilingual requests.
- [ ] Provide structured VRoom task definitions and results for the common orchestrator. A single furniture action can run directly. A request to furnish a room can be decomposed into catalogue search, placement planning, approved operations and verification.
- [ ] Integrate the shared model registry when available. Catalogue photo recognition is a vision task and speech recognition is a speech-to-text task. Each can use a suitable model independently of the conversation model.
- [ ] Keep the Unity Editor as the authority for scene state and edits. A model on another device can propose placement or identify furniture, and the VRoom host validates and performs the operation.
- [ ] Preserve the local Ollama workflow and the existing CLI and HTTP contract while adopting common orchestration.

### 3. Test end to end

- [ ] Run a scenario on a real VRoom apartment, from prompt to verified scene result, for each supported tool.
- [ ] Include an unclear furniture name, missing catalogue match, collision or blocked doorway, wrong project, Editor unavailable, interrupted download, cancelled task and repeated request.
- [ ] Test catalogue vision with representative photos, unavailable model behavior and concurrent or cancelled requests. Verify the optional Whisper service with spoken VRoom commands.
- [ ] Add scripted tests for the VRoom-specific tools and orchestration integration while retaining real Editor acceptance checks.

## Example workflow

Request: furnish the living room with a sofa, coffee table and two chairs.

1. Find the user's selected apartment and read the living room and existing furniture.
2. Search the VRoom catalogue for appropriate models. If needed, use the specialized vision model to identify candidate photos.
3. Plan placements using room bounds and existing furniture. Resolve uncertain choices before applying them.
4. Execute the placement actions through the running VRoom Editor. Dependent scene writes run in order.
5. Read the resulting furniture and report exactly which items were placed or could not be placed.

## Phase A acceptance criteria

- Natural language commands reliably edit the selected scene in VRoom.
- Single actions complete with minimal model calls. Multi-action requests are broken into verified steps through the common orchestration layer when available.
- Scene changes are accurate, authorized, and safe to retry after interruption. The user receives truthful results when work remains incomplete.
- Local-only mode remains usable with an Ollama model, with graceful handling of optional vision and speech capabilities.
- Automated tests pass and a real VRoom Editor demonstration exercises the full editing workflow.

## Phase 2. 3D ITKP expansion

Later development can add framework-wide project understanding, Unity scene and gameplay development, engine-package knowledge, constructors, schemas, build and test execution, and editing other 3D ITKP projects. Define the detailed requirements after Phase A acceptance.

The common architecture and ownership are recorded in the frameworks workspace at `ai/agent-orchestration-plan.md`.
