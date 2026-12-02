import type { Framework } from '../types';

// Subcategory numbers and wording checked against the NIST AI RMF Playbook
// (airc.nist.gov) on 2026-12-02. Titles are shortened only where marked.

export const nistAiRmf: Framework = {
  id: 'nist-ai-rmf',
  name: 'NIST AI Risk Management Framework',
  publisher: 'NIST',
  edition: 'AI RMF 1.0 (NIST AI 100-1, January 2023)',
  source: 'https://www.nist.gov/itl/ai-risk-management-framework',
  catalogVersion: '1.0.0',
  scope:
    "The AI RMF is about how an organization manages AI risk. Riskbound is one tool inside that: it controls and records the actions agents take through it. It does not run the organization's risk process, and it sees nothing an agent does without asking it. Listed here are the subcategories where Riskbound gives a control or evidence, and some it does not touch, so the gaps show.",
  items: [
    {
      id: 'govern-1-1',
      ref: 'GOVERN 1.1',
      group: 'GOVERN',
      title:
        'Legal and regulatory requirements involving AI are understood, managed, and documented.',
      coverage: 'none',
      controls: [],
      why: 'This is legal work. Riskbound holds no register of laws or obligations.',
      gaps: 'Keep your own register of the requirements that apply to your agents.',
      unsure: null,
    },
    {
      id: 'govern-1-4',
      ref: 'GOVERN 1.4',
      group: 'GOVERN',
      title:
        'The risk management process and its outcomes are established through transparent policies, procedures, and other controls based on organizational risk priorities.',
      coverage: 'partial',
      controls: ['policy-check', 'policy-versioning'],
      why: 'A Cedar policy is a written, versioned control that is enforced on every agent action that goes through Riskbound, and each version made live is a signed event.',
      gaps: "The organization's risk priorities, procedures and the process around the policy are yours to set and document.",
      unsure: null,
    },
    {
      id: 'govern-1-5',
      ref: 'GOVERN 1.5',
      group: 'GOVERN',
      title:
        'Ongoing monitoring and periodic review of the risk management process and its outcomes are planned, and organizational roles and responsibilities are clearly defined.',
      coverage: 'partial',
      controls: ['decision-log', 'watch-score', 'failure-groups'],
      why: 'Riskbound gives the data to review: every decision and its outcome, a risk score per agent and grouped failures.',
      gaps: 'Planning the review, how often it happens and who does it is not in Riskbound.',
      unsure:
        'Title shortened: the full text ends "including determining the frequency of periodic review."',
    },
    {
      id: 'govern-1-6',
      ref: 'GOVERN 1.6',
      group: 'GOVERN',
      title:
        'Mechanisms are in place to inventory AI systems and are resourced according to organizational risk priorities.',
      coverage: 'partial',
      controls: ['agent-registry', 'agent-inventory'],
      why: 'Every agent must be registered to act, and Watch lists every agent registered or seen with the tools it called.',
      gaps: 'Only agents that call Riskbound are listed. Models, other AI systems and agents that bypass Riskbound are not.',
      unsure: null,
    },
    {
      id: 'govern-1-7',
      ref: 'GOVERN 1.7',
      group: 'GOVERN',
      title:
        "Processes and procedures are in place for decommissioning and phasing out of AI systems safely and in a manner that does not increase risks or decrease the organization's trustworthiness.",
      coverage: 'partial',
      controls: ['kill-switch', 'agent-registry'],
      why: 'An agent can be killed, which is permanent and recorded, so it can no longer act through Riskbound.',
      gaps: 'The phase-out process, data handling and shutting down the agent itself are yours.',
      unsure: null,
    },
    {
      id: 'govern-2-1',
      ref: 'GOVERN 2.1',
      group: 'GOVERN',
      title:
        'Roles and responsibilities and lines of communication related to mapping, measuring, and managing AI risks are documented and are clear to individuals and teams throughout the organization.',
      coverage: 'none',
      controls: [],
      why: 'Riskbound records who approved an action or changed a policy, but it does not define or document roles.',
      gaps: 'Document roles yourself. The names in approval and policy events can show the roles were used.',
      unsure: null,
    },
    {
      id: 'govern-4-3',
      ref: 'GOVERN 4.3',
      group: 'GOVERN',
      title:
        'Organizational practices are in place to enable AI testing, identification of incidents, and information sharing.',
      coverage: 'partial',
      controls: ['policy-check', 'failure-groups', 'decision-log'],
      why: 'A policy can be simulated before it goes live and actions can run as dry runs. Failed and blocked actions are grouped so incidents stand out.',
      gaps: 'Testing the agent and its model, and sharing information about incidents, are yours.',
      unsure: null,
    },
    {
      id: 'govern-6-1',
      ref: 'GOVERN 6.1',
      group: 'GOVERN',
      title:
        "Policies and procedures are in place that address AI risks associated with third-party entities, including risks of infringement of a third party's intellectual property or other rights.",
      coverage: 'none',
      controls: [],
      why: 'Riskbound does not assess vendors, models or data sources.',
      gaps: 'Third-party risk policies are yours.',
      unsure: null,
    },
    {
      id: 'map-3-5',
      ref: 'MAP 3.5',
      group: 'MAP',
      title:
        'Processes for human oversight are defined, assessed, and documented in accordance with organizational policies from the GOVERN function.',
      coverage: 'partial',
      controls: ['human-approval', 'policy-versioning'],
      why: "The policy states, in versioned text, which actions need a person, and every approval or denial is recorded with the person's name.",
      gaps: 'Assessing whether the oversight works, and who may approve what, is yours.',
      unsure: null,
    },
    {
      id: 'map-4-2',
      ref: 'MAP 4.2',
      group: 'MAP',
      title:
        'Internal risk controls for components of the AI system including third-party AI technologies are identified and documented.',
      coverage: 'partial',
      controls: [
        'policy-check',
        'rate-limit',
        'spend-cap',
        'gateway',
        'policy-versioning',
      ],
      why: "Riskbound's controls on agent actions are named and their settings are recorded: the live policy, limits per agent and the gateway tool list.",
      gaps: 'Controls on the model, data and other components are outside Riskbound.',
      unsure: null,
    },
    {
      id: 'measure-2-4',
      ref: 'MEASURE 2.4',
      group: 'MEASURE',
      title:
        'The functionality and behavior of the AI system and its components are monitored when in production.',
      coverage: 'partial',
      controls: [
        'decision-log',
        'result-reporting',
        'agent-inventory',
        'watch-score',
        'failure-groups',
      ],
      why: 'Every action an agent asks for, its outcome and its reported result are recorded and summarized on Watch.',
      gaps: 'Only actions through Riskbound. Model outputs and quality are not monitored.',
      unsure:
        'Title shortened: the full text includes "as identified in the MAP function".',
    },
    {
      id: 'measure-2-7',
      ref: 'MEASURE 2.7',
      group: 'MEASURE',
      title: 'AI system security and resilience are evaluated and documented.',
      coverage: 'partial',
      controls: ['fail-closed', 'signed-evidence', 'gateway'],
      why: 'Riskbound blocks on any error, keeps tool credentials out of the agent when the gateway is used, and signs its records.',
      gaps: 'Evaluating the security of the agent and its model, such as testing for prompt injection, is yours.',
      unsure:
        'Title shortened: the full text includes "as identified in the MAP function".',
    },
    {
      id: 'measure-2-8',
      ref: 'MEASURE 2.8',
      group: 'MEASURE',
      title:
        'Risks associated with transparency and accountability are examined and documented.',
      coverage: 'partial',
      controls: ['decision-log', 'signed-evidence', 'evidence-sealing', 'human-approval'],
      why: 'Each action has a signed record of what was asked, which policy version decided and who approved, which an outside party can check.',
      gaps: 'Examining and documenting these risks is yours. The records are input to it.',
      unsure:
        'Title shortened: the full text includes "as identified in the MAP function".',
    },
    {
      id: 'measure-3-1',
      ref: 'MEASURE 3.1',
      group: 'MEASURE',
      title:
        'Approaches, personnel, and documentation are in place to regularly identify and track existing, unanticipated, and emergent AI risks.',
      coverage: 'partial',
      controls: ['watch-score', 'failure-groups'],
      why: 'Watch tracks a risk score per agent over time and groups new kinds of failure.',
      gaps: 'People and documentation for tracking risks are yours.',
      unsure: "The end of this subcategory's text was not checked word for word.",
    },
    {
      id: 'measure-3-3',
      ref: 'MEASURE 3.3',
      group: 'MEASURE',
      title:
        'Feedback processes for end users and impacted communities to report problems and appeal system outcomes are established and integrated into AI system evaluation metrics.',
      coverage: 'none',
      controls: [],
      why: 'Riskbound has no channel for end users to report problems or appeal.',
      gaps: 'Build a feedback and appeal channel yourself.',
      unsure: "The end of this subcategory's text was not checked word for word.",
    },
    {
      id: 'manage-1-3',
      ref: 'MANAGE 1.3',
      group: 'MANAGE',
      title:
        'Responses to the AI risks deemed high priority are developed, planned, and documented. Risk response options can include mitigating, transferring, avoiding, or accepting.',
      coverage: 'partial',
      controls: [
        'policy-check',
        'policy-versioning',
        'spend-cap',
        'rate-limit',
        'human-approval',
      ],
      why: 'A policy, a cap or an approval rule is a documented response to a risk from agent actions, and each change is versioned.',
      gaps: 'Choosing the responses and documenting why is yours.',
      unsure:
        'Title shortened: the full text includes "as identified by the Map function".',
    },
    {
      id: 'manage-2-3',
      ref: 'MANAGE 2.3',
      group: 'MANAGE',
      title:
        'Procedures are followed to respond to and recover from a previously unknown risk when it is identified.',
      coverage: 'partial',
      controls: ['kill-switch', 'policy-versioning'],
      why: 'An agent or the whole tenant can be stopped at once, and a new policy version can close the gap. Both are recorded.',
      gaps: 'The procedure, and recovery outside Riskbound, are yours.',
      unsure: null,
    },
    {
      id: 'manage-2-4',
      ref: 'MANAGE 2.4',
      group: 'MANAGE',
      title:
        'Mechanisms are in place and applied, responsibilities are assigned and understood to supersede, disengage, or deactivate AI systems that demonstrate performance or outcomes inconsistent with intended use.',
      coverage: 'partial',
      controls: ['kill-switch', 'fail-closed', 'policy-check'],
      why: 'The mechanism is there and recorded: a tenant kill switch, pause and kill per agent, and a policy that blocks actions outside intended use.',
      gaps: 'Assigning who may pull the switch, and stopping the agent itself, are yours. Riskbound stops its actions, not its process.',
      unsure: null,
    },
    {
      id: 'manage-3-1',
      ref: 'MANAGE 3.1',
      group: 'MANAGE',
      title:
        'AI risks and benefits from third-party resources are regularly monitored, and risk controls are applied and documented.',
      coverage: 'partial',
      controls: ['gateway', 'policy-check'],
      why: 'Calls to third-party tools through the gateway are checked and recorded like any action.',
      gaps: 'Monitoring third-party models and data is outside Riskbound.',
      unsure:
        'Whether tool calls are what this subcategory means by third-party resources is our reading.',
    },
    {
      id: 'manage-4-1',
      ref: 'MANAGE 4.1',
      group: 'MANAGE',
      title:
        'Post-deployment AI system monitoring plans are implemented, including mechanisms for capturing and evaluating input from users and other relevant AI actors, appeal and override, decommissioning, incident response, recovery, and change management.',
      coverage: 'partial',
      controls: [
        'agent-inventory',
        'watch-score',
        'human-approval',
        'kill-switch',
        'policy-versioning',
      ],
      why: 'Riskbound gives several of the mechanisms named: monitoring, override by a person, stopping an agent and versioned change.',
      gaps: 'The plan, user input, appeal and recovery are yours.',
      unsure: null,
    },
    {
      id: 'manage-4-3',
      ref: 'MANAGE 4.3',
      group: 'MANAGE',
      title:
        'Incidents and errors are communicated to relevant AI actors including affected communities. Processes for tracking, responding to, and recovering from incidents and errors are followed and documented.',
      coverage: 'partial',
      controls: ['failure-groups', 'decision-log'],
      why: 'Failed and blocked actions are recorded and grouped, which helps track incidents.',
      gaps: 'Communicating incidents and the response process are yours.',
      unsure: null,
    },
  ],
};
