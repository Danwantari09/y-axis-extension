"""Which skills a job ad names, for any kind of job. Rules only, no AI, and nothing that is not in the ad's own words.

Three readers, in this order:
1. Known skills of every trade, each with the other ways people write it ("F&B" is "food and beverage").
2. The ad's own skill list ("Key Skills", "Skills required: ..."), taken as written.
3. Only when those find fewer than three: what the ad asks "experience with", "knowledge of", "proficient in".

Personal qualities (communication, teamwork, hard-working) are left out: nearly every ad asks for them, and counting
them would raise every score without saying anything about the job.

A line is `name | other wording | ...`. `ad:` before a wording means it counts only when found in the ad, `cv:` only in the
resume. A wording that starts with `re:` is a pattern."""
import functools
import re

MIN_TERMS = 3       # with fewer skills than this, one word decides the whole number: no percentage is given

KNOWN = r"""
# hotels, restaurants, travel
guest service | guest services | guest relations | guest experience | guest satisfaction | customer service | customer care | client service
food and beverage | f&b | f & b | food & beverage
table service | waiting tables | waitering | serving guests | serve guests | food service | ad:serving food | order taking | taking orders | take orders | re:serv(?:e|ing) (?:food|meals|dishes)(?: and| &)? ?(?:beverages|drinks)?
fine dining
banquets | banqueting | banquet | catering
event management | event planning | events management | event coordination | event operations | organising events | organizing events
bartending | bar service | mixology | cocktails | bar operations
barista | coffee making | espresso
upselling | upsell | up-sell | up-selling | cross-selling | suggestive selling
menu planning | menu development | menu engineering | menu design
menu knowledge | knowledge of the menu | re:(?:explain|present|describ)(?:e|ing)? (?:the )?menus?(?: items)? | re:know(?:s|ing)? (?:the |our )?menu
product knowledge
food safety | food hygiene | sanitation | food handling | hygiene standards | food handler | servsafe
haccp
food cost | food costing | food cost control | cost of goods
food preparation | food prep | food production | mise en place | mise-en-place
cooking | cookery | culinary skills | culinary arts | culinary techniques | cv:culinary
baking | pastry | bakery
kitchen management | kitchen operations | kitchen brigade
restaurant operations | restaurant management | running a restaurant | outlet operations | cv:restaurant manager
hotel operations | hotel management | hospitality management
front office | front desk | reception | receptionist | check-in and check-out | guest check-in
reservations | reservation system | table reservations | table bookings | room bookings | booking system
housekeeping | room cleaning | laundry
revenue management | yield management
opera pms | opera | property management system
pos system | pos | point of sale | point-of-sale | micros | simphony
complaint handling | guest complaints | customer complaints | handling complaints | handle complaints | resolve complaints | complaint resolution | re:(?:handl|resolv|address)\w* (?:\w+ ){0,3}complaints
travel booking | airline ticketing | air ticketing | amadeus | galileo | sabre
tour planning | itinerary planning
# running a team or a site
staff training | training staff | team training | employee training | train staff | re:train(?:ing|ed)? (?:\w+ ){0,3}(?:staff|team|employees|colleagues|members|personnel|associates|waiters|servers)
rosters | rostering | rota | rotas | roster | duty roster | shift planning | staff scheduling | shift scheduling | scheduling staff | re:schedul(?:e|es|ing) (?:\w+ ){0,2}(?:staff|shifts|team|employees)
team supervision | team management | supervisory skills | supervisory experience | supervisory and managerial | supervising staff | staff supervision | supervise staff | re:supervis(?:e|es|ed|ing) (?:\w+ ){0,4}(?:staff|team|employees|waiters|servers|crew|workers) | re:(?:led|leads?|leading|manag(?:e|ed|es|ing)) (?:a |the |our )?(?:\w+ ){0,3}(?:team|staff|crew)
inventory management | inventory control | inventory | stock control | stock management | stock taking | stocktaking
cost control | cost management | cost reduction | controlling costs | control costs
budgeting | budget management | budgets | budget control
p&l | profit and loss | p & l | profit & loss
vendor management | supplier management | managing vendors | supplier relations | vendor relations
procurement | purchasing | sourcing
sop | sops | standard operating procedures
health and safety | health & safety | safety compliance | occupational health | ohs | hse | ehs | workplace safety | safety regulations | safety standards
risk assessment | risk management
quality control | quality assurance | qa/qc | quality checks | quality inspection
cash handling | re:(?:handl|process|collect|tak)(?:e|ing) (?:\w+ )?payments | cash management | cashiering | cashier | handling cash
performance management | performance reviews | appraisals
# shops and sales
retail operations | store operations | store management | retail management
visual merchandising | merchandising
b2b sales | business to business | corporate sales
b2c sales
retail sales | in-store sales
sales targets | sales target | achieving targets | meeting targets | sales goals | sales quota
lead generation | generating leads | prospecting
cold calling | outbound calls | telesales | telemarketing
business development
account management | cv:account manager | key account | key accounts | client management
negotiation | negotiating | negotiations | negotiate
sales forecasting
customer retention
call centre | call center | contact centre | contact center | inbound calls | bpo
# office and administration
ms office | microsoft office | office 365 | microsoft 365
excel
powerpoint
data entry
calendar management | diary management | managing calendars
document control | records management | record keeping | filing
minutes of meetings | meeting minutes | minute taking
travel arrangements
typing
# accounting and finance
accounts payable | vendor invoices | invoice processing | ap/ar
accounts receivable | re:payables? (?:and|&) (?:accounts )?receivables? | debt collection | ap/ar
general ledger | journal entries
bank reconciliation | reconciliation | reconciliations | reconcile accounts
bookkeeping | book keeping
financial reporting | financial statements | month-end close | month end closing | month end close
financial analysis | financial modelling | financial modeling
management reporting | mis reporting | mis reports
forecasting
taxation | vat | gst | tax returns | tax filing | tds
auditing | audit | internal audit | external audit
payroll | payroll processing | wps
ifrs
gaap | us gaap
tally | tally erp
quickbooks
xero
credit control | credit analysis | underwriting
investment analysis | equity research | portfolio management
kyc | know your customer
aml | anti money laundering | anti-money laundering
compliance | regulatory compliance
treasury | cash flow
# people and HR
recruitment | talent acquisition | hiring | recruiting | staffing
onboarding | employee onboarding
employee relations | industrial relations
hris | hrms | workday | successfactors
labour law | labor law | employment law
compensation and benefits | compensation & benefits
learning and development | l&d | training and development | training & development
# health and care
patient care | nursing care | bedside care | care of patients
nursing | registered nurse | staff nurse
vital signs | monitoring vitals
medication administration | administering medication | administer medication | medication management
wound care | wound dressing
infection control | infection prevention
bls | basic life support
acls | advanced cardiac life support
first aid | cpr
icu | intensive care | critical care
phlebotomy | blood collection | venipuncture
patient assessment | nursing assessment | patient records
electronic medical records | emr | ehr | electronic health records | cerner
physiotherapy | physical therapy | rehabilitation
pharmacy | dispensing | pharmacology
medical coding | icd-10 | cpt coding
medical billing
elderly care | aged care | geriatric care | cv:caregiving | cv:caregiver
childcare | child care | babysitting
laboratory testing | lab testing | laboratory techniques | sample analysis
radiology | x-ray | ultrasound | mri
clinical trials | clinical research | gcp guidelines
dental care | dental assisting | dentistry
dha license | dha licence | dha | haad | doh license | doh licence | moh license | prometric
# teaching
lesson planning | lesson plans | plan lessons
classroom management | re:manag(?:e|ing) (?:the |a )?class(?:room)?s?
curriculum development | curriculum planning | curriculum design | curriculum
student assessment | assessing students | assess students | grading
special education | sen | special needs
early childhood education | early years | eyfs | montessori | kindergarten
e-learning | online teaching | lms | learning management system
# building and property
autocad | auto cad
revit
bim | building information modeling | building information modelling
civil 3d
staad pro | staad | etabs
primavera | primavera p6 | p6
ms project | microsoft project
quantity surveying | boq | bill of quantities | quantity take-off | quantity takeoff
estimating | estimation | cost estimation | tendering
site supervision | site management | supervise site
construction management | construction supervision
structural design | structural analysis | structural engineering
concrete works | concreting | formwork | rebar
surveying | land surveying | total station
mep | mechanical electrical and plumbing
hvac | air conditioning | refrigeration | chillers
interior design | space planning
facilities management | facility management | building maintenance
property management | leasing | tenancy
sketchup
# trades and factory
welding | welder | mig | tig | arc welding | smaw | gtaw
fabrication | metal fabrication | sheet metal
plumbing | pipe fitting | pipefitting
electrical installation | electrical wiring | wiring | electrical maintenance
carpentry | joinery | woodworking
painting | spray painting
masonry | bricklaying | tiling
cnc | cnc machining | cnc programming | machining | lathe | milling
machine operation | operating machines | operate machines | machine operator
assembly | assembly line
preventive maintenance | preventative maintenance | planned maintenance | equipment maintenance
troubleshooting | fault finding | fault-finding | diagnose faults | root cause analysis
reading drawings | blueprint reading | read blueprints | technical drawings | engineering drawings | shop drawings
power tools | hand tools
vehicle maintenance | automotive repair | vehicle repair | auto mechanic | vehicle diagnostics
# engineering
solidworks | solid works
catia
ansys
cad
fea | finite element analysis
gd&t | geometric dimensioning
dfm | design for manufacturing | design for manufacturability
thermodynamics
prototyping | prototype | prototypes
matlab | simulink
plc | plc programming | programmable logic controller
scada
pcb design | pcb
embedded systems | embedded c | firmware
power systems | substation | switchgear | high voltage
instrumentation and control | instrumentation engineering | instrumentation engineer | instrumentation systems | calibration
lean
six sigma
continuous improvement | kaizen | 5s methodology
production planning | capacity planning | manufacturing operations
iso 9001 | iso standards | iso 14001 | iso 45001
gmp | good manufacturing practice | good manufacturing practices
oil and gas | oil & gas
nebosh
iosh
osha
# stores, delivery, transport
warehouse operations | warehousing | warehouse management | warehouse
order picking | picking and packing | pick and pack | picking & packing | packing
forklift | forklift operation | forklift license | forklift licence
logistics | logistics coordination | freight | freight forwarding
supply chain | supply chain management | scm
import and export | import/export | customs clearance | customs documentation | incoterms
driving licence | driving license | driver's license | drivers license | driver's licence | valid license | uae license | uae driving | ad:driving
fleet management | vehicle fleet
route planning | delivery routes
wms | warehouse management system
# security, cleaning, looks, land
security operations | access control | patrolling | patrol | sira | security guard
cctv | surveillance
cleaning | cleaning services | sanitizing
hairdressing | hair styling | hair cutting | hairstyling
beauty therapy | facials | waxing | manicure | pedicure
massage | massage therapy | spa treatments
make-up | makeup artistry
personal training | fitness training | fitness instruction
gardening | landscaping | horticulture
farming | agriculture | crop management | livestock
aviation safety | cabin crew | cabin service | ground handling
# law
legal research
contract drafting | drafting contracts | contract review | legal drafting
contracts | contract management | contract administration
litigation
# marketing, writing, design
seo | search engine optimization | search engine optimisation
sem | search engine marketing | ppc | paid search
google ads | adwords | google adwords
meta ads | facebook ads | instagram ads
google analytics | ga4
social media | social media marketing | social media management
email marketing | mailchimp
content | content marketing | content strategy | content creation | content writing | copywriting | cv:content
branding | brand management | brand strategy
digital marketing
market research
public relations | media relations
roas | return on ad spend
photography
video editing | premiere pro | final cut
photoshop | adobe photoshop
illustrator | adobe illustrator
indesign
graphic design
adobe creative suite | creative cloud
figma
wireframing | wireframes
ui/ux | ux design | ui design | user experience design | ux/ui
user research | usability testing | user interviews | customer discovery | customer interviews
portfolio
wordpress
# product, projects, analysis
product management | cv:product manager | cv:product owner
project management | cv:project manager | managing projects | manage projects | project delivery
program management | programme management | cv:program manager
pmp
prince2
stakeholder management | stakeholder engagement | managing stakeholders | manage stakeholders | stakeholder communication
roadmap | roadmaps | product roadmap | roadmapping
product strategy | product vision
prd | prds | product requirements | product requirement documents
user stories | user story
backlog | backlog management | product backlog | backlog grooming
go-to-market | gtm | go to market
product launch | product launches
a/b testing | ab testing | a/b tests | experimentation | split testing
kpi | kpis | success metrics | okrs
analytics
data analysis | analysing data | analyzing data | analyse data | analyze data | data-driven
funnel analysis | funnels | conversion funnel | conversion rate
agile | agile methodologies
scrum | scrum master
kanban
jira
confluence
requirements gathering | gathering requirements | gather requirements | requirement gathering | requirements elicitation
business requirements | brd | brds
business analysis | cv:business analyst
process mapping
process improvement | process improvements | process optimization | process optimisation | improving processes | improve processes
bpmn
uat | user acceptance testing
competitive analysis | competitor analysis | market analysis
pricing | pricing strategy
fintech
payments
e-commerce | ecommerce
saas
mentoring | re:coaching(?! (?:fees|class|classes|institute|cent))
# data and software
sql | re:\b(?:my|postgre|ms ?)?sql\b
python
r programming | r studio | rstudio
statistics | statistical analysis | statistical
tableau
power bi | powerbi
looker
mixpanel
amplitude
machine learning | ml models
deep learning | neural networks | tensorflow | pytorch
nlp | natural language processing
generative ai | genai | llm | llms | large language models | prompt engineering
data warehousing | data warehouse | snowflake | redshift | bigquery
etl | data pipelines | data pipeline | airflow | dbt
spark
java | core java
spring boot | spring framework
javascript | re:\bjava ?script\b | es6
typescript
react
angular | angularjs
vue | vue.js | vuejs
node.js | nodejs | node js
html | html5
css | css3 | sass
php | laravel
c++
c#
.net | asp.net | dotnet
golang | re:\bgo(?:lang)? (?:developer|programming|language|microservices)\b
ruby on rails | ruby
kotlin
swift
android | android development
flutter
rest api | restful | rest apis | apis | api | api integration | api design | web services
graphql
microservices
mongodb | nosql
redis
kafka
git | github | gitlab
ci/cd | continuous integration | jenkins
docker | containers | containerization
kubernetes | k8s
terraform | infrastructure as code
aws | amazon web services
azure | microsoft azure
gcp | google cloud
linux | unix
devops
system design | system architecture | solution architecture
test automation | selenium | automation testing | automated testing | cypress
manual testing | writing test cases | test case design | cv:test cases | functional testing | regression testing
cybersecurity | cyber security | information security | iso 27001
network administration | networking protocols | tcp/ip | ccna | routing and switching | firewalls
it support | technical support | help desk | helpdesk | desktop support
active directory
vmware | virtualization | virtualisation
sap | sap erp | sap fico | sap mm | s/4hana
oracle | oracle erp
erp | erp systems
salesforce
hubspot
crm | crm systems | customer relationship management
servicenow
# languages and tests
english | ad:fluent english | ad:fluent in english | ad:english proficiency | ad:spoken english | ad:english speaking | ad:english communication
arabic
hindi
german
french
spanish
italian
mandarin | chinese language
russian
ielts
toefl
"""

# "English" is named by ads that ask for it and by ads that only mention it ("apply in English"): the ad has to ask
_AD_ONLY_STRICT = {
    "english": r"(?:fluen(?:t|cy)|proficien\w*|good|excellent|strong|command|spoken|written|knowledge|speak\w*|read|level|conversational)[^.\n;]{0,45}\benglish\b|"
               r"\benglish\b[^.\n;]{0,30}(?:fluen\w*|proficien\w*|skills?|speaking|speaker|required|mandatory|must|is a|language|spoken|written|essential)",
    # one everyday word each: only when the ad is asking for the work itself
    "content": r"\bcontent (?:marketing|strateg\w+|creat\w+|writ\w+|management|production|calendar|plan\w*|development|design\w*)\b|\bcopywriting\b|\bcreat\w+ (?:\w+ ){0,2}content\b",
    "portfolio": r"\b(?:design|online|creative|ux) portfolio\b|\bportfolio (?:of (?:your |past |previous )?(?:work|projects|designs)|link|showcas\w+|required)\b(?! of (?:brands|companies|hotels|products|properties|businesses|restaurants))",
    "opera pms": r"\bopera\b(?! (?:house|singer|music))|\bproperty management systems?\b|\b(?:hotel|using|opera|cloud) pms\b|\bpms (?:system|software)",
    "recruitment": r"\b(?:recruitment|talent acquisition|full[- ]cycle recruiting|recruiting (?:and|&|staff|talent|candidates|experience|new))\b(?! (?:process|agency|agencies|team|fraud|scam|consultant will|fee|fees|department|privacy))|"
                   r"\bhiring,? (?:of\b|and training|and onboarding|onboarding|training|staff|new)|\b(?:recruit|hire)(?:,| and) (?:train|onboard|develop)",
    "auditing": r"\bauditing\b|\b(?:internal|external|statutory|financial|safety|quality|compliance|stock|site|food safety) audits?\b|\b(?:conduct|perform|lead|carry out|carrying out|support|manag)\w* (?:\w+ ){0,3}audits\b",
    "contracts": r"(?<!term )(?<!employment )(?<!dependency )\bcontracts\b|\bcontract (?:management|administration)\b",
    "clinical trials": r"\bclinical trials?\b|\bclinical research\b(?! tools?)",
    "prototyping": r"\bprototyping\b|\bprototype (?:design|build|development|parts|testing)\b|\b(?:build|design|develop|test)\w* (?:\w+ ){0,2}prototypes\b",
    "compensation and benefits": r"\b(?:manag|administ|design|develop|overs|benchmark)\w* (?:\w+ ){0,3}compensation (?:and|&) benefits\b|\bcompensation (?:and|&) benefits (?:specialist|programs?|policies|structures?|administration)\b",
    "acls": r"\badvanced cardiac life support|\b(?:bls|cpr|pals|certif\w*)\b[^.\n]{0,40}\bacls\b|\bacls\b[^.\n]{0,40}\b(?:bls|cpr|pals|certif\w*)\b",
    "agile": r"\bagile (?:method\w*|scrum|development|framework|ceremon\w+|environment|delivery|product|software|practices|principles|teams?|project)\b|(?<=[,/(] )agile\b|(?<=[/(])agile\b|\bagile\s*[,/)]|\b(?:in|with|of|using) agile\b",
    "sap": r"\bsap (?:erp|fico|mm|sd|hana|s/4|b1|business|system|software|module|abap|ariba|successfactors)|\bs/4 ?hana\b|(?<!\()\bsap\b(?!\s*(?:/|programs?|access|facilit|sci|security|environment|materials?))",
    "childcare": r"\b(?:provid\w*|experience|qualified|background|work\w*|certificat\w*|qualification|diploma)\b[^.\n]{0,30}\bchild ?care\b|\bchild ?care (?:worker|assistant|centre|center|experience|qualification|professional)|\bbabysitting\b|\bcar(?:e|ing) (?:for|of) (?:\w+ )?children\b",
    "farming": r"\b(?:farm|crop|livestock|harvest\w*|irrigation)\b[^.\n]{0,60}\b(?:management|experience|operat\w+|work|machinery|techniques|maintenance)\b|\bfarming\b",
    "driving licence": r"\b(?:driving|driver'?s?|uae|gcc|valid|light|heavy)[ -](?:\w+ ){0,2}licen[cs]e|\blicen[cs]e to drive",
    "compliance": r"\b(?:regulatory|legal|safety|statutory|policy|tax|ensur\w+|maintain\w*) (?:\w+ ){0,2}compliance\b|(?<!in )\bcompliance (?:with|officer|requirements|monitoring|standards|program\w*|audits?)\b",
    "assembly": r"\bassembly (?:line|of|work|process\w*|operat\w+)\b|\bassembl(?:e|ing) (?:\w+ )?(?:parts|components|products|units)\b",
    "painting": r"\bpainting (?:work|works|skills|techniques|and)\b|\bspray painting\b|\bpainter\b",
}
# words that are also ordinary English ("must excel in a busy team", "react quickly", "a lean team", "CAD 50,000"): the
# same strict reading for the ad and for the resume
_STRICT = {
    "excel": r"\b(?:ms|microsoft|advanced|basic)[ -]excel\b|\bexcel (?:skills?|sheets?|spreadsheets?|reports?|reporting|formulas?|macros?|vba|dashboards?|models?|modell?ing)\b|"
             r"(?<!to )(?<!must )(?<!will )(?<!can )(?<!you )(?<!who )(?<!we )(?<!they )\bexcel\b(?=\s*(?:[,;:/&|)(.\n]|$|and (?!grow|thrive|succeed)|or ))",
    "react": r"\breact(?:\.?js| native)\b|\breact\b(?! (?:to|quickly|promptly|calmly|appropriately|fast|well|positively|swiftly|immediately|in|under|accordingly)\b)",
    "lean": r"\blean (?:manufacturing|six|principles|production|methodolog\w+|thinking|tools|management|process\w*|practices|techniques|construction)\b|(?<!a )\blean\b(?=\s*(?:[,;/&|)\n]|$))",
    "cad": r"\b(?:2d|3d)[ /]*cad\b|\bcomputer[ -]aided design\b|(?<![\d$])(?<![\d$] )(?<!in )\bcad\b(?!\s*[\d$])(?! per)",
    "swift": r"\bswift ?ui\b|\bios (?:development|developer|apps?)\b|\bswift\b(?=\s*(?:[,;/)]|programming|language|developer))",
    "spark": r"\b(?:apache |py)spark\b|\bhadoop\b|\bspark (?:sql|streaming|jobs?)\b|(?<=, )spark\b(?=\s*[,;/.)])",
    "payments": r"\bpayments? (?:gateways?|systems?|products?|industry|platforms?|domain|processing|infrastructure|solutions|apis?|flows?)\b|\bdigital (?:payments|wallets?)\b|\bupi\b|"
                r"\bfintech\W+(?:\w+\W+)?payments\b|(?<=, )payments\b(?=\s*[,;/.)])",
    "analytics": r"(?<!google )\banalytics\b",
}
# a benefit, a promise or a legal line is about the employer, not a skill it asks for
_NOT_ASKING = re.compile(r"^\W*(?:(?:our|the|your|total|full|pay|salary|compensation|employee|additional|global)\W+(?:(?:and|&)\W+)?)*(benefits?|perks|what we offer|we offer|what you.?ll get|what.?s in it|"
                         r"salary|compensation|pay (?:range|transparency)|equal (?:employment )?opportunit|eeo|diversity|how to apply|disclaimer|privacy|accommodations?|fair chance)\b", re.I)
# "About Figma", "Who we are": what the company sells is not what the job asks for. "About the role" is.
_COMPANY = re.compile(r"^\W*(?:about (?!the (?:role|job|position|team|opportunity)|this|you\b|your\b)|who we are|why (?:join|work|you)|our (?:company|mission|story|culture|values)|company (?:overview|description|profile))", re.I)
# one sentence of the small print, wherever it stands
_SMALL_PRINT = re.compile(r"equal (?:employment )?opportunit|regardless of|without regard to|protected (?:veteran|class|status|characteristic)|sexual orientation|reasonable accommodation|background check|"
                          r"401 ?\(?k|parental leave|maternity|paid (?:time off|leave|holiday|vacation|sick)|(?:health|medical|dental|vision|life|travel) insurance|\bdental\b[^.]{0,20}\bvision\b|stipend|"
                          r"reimburs|employee (?:discount|assistance)|wellness|equity (?:grant|package)|stock option|base (?:salary|pay)|pay range|compensation package|total (?:rewards|compensation)|"
                          r"recruit\w* (?:agenc|fraud|scam|process|privacy|team|firm)|(?:staffing|recruitment|recruiting|search) (?:agenc|firm)|unsolicited|applicants?\b[^.]{0,40}\b(?:privacy|rights|consider)|privacy (?:policy|notice|statement)|e-?verify|"
                          r"export (?:control|regulation)|\bitar\b|(?:hiring|recruitment|interview) process|(?:founded|headquartered) in|our mission|we (?:offer|provide) (?:a |an )?(?:competitive|comprehensive|generous)|perks|child ?care (?:benefit|support|subsid|leave|assist)|"
                          r"arrest|conviction|local law 144|bias audit|hiring decisions|recruiting contact", re.I)
_SOFT = re.compile(r"^(good |strong |excellent |effective |great |verbal |written |basic )*(communication|interpersonal|team ?work|team ?player|leadership|"
                   r"time management|problem[- ]solving|attention to detail|detail[- ]oriented|multi[- ]?tasking|flexib\w+|adaptab\w+|"
                   r"hard[- ]?work\w*|positive attitude|motivat\w+|self[- ]motivat\w+|organi[sz]ation(?:al)?|critical thinking|creativ\w+|"
                   r"customer focus|punctual\w*|reliab\w+|work under pressure|decision[- ]making|analytical|teamwork|honest\w*|smart|energetic|"
                   r"ownership|collaborat\w+|english)( skills?| thinking| abilit\w+)?$", re.I)
_ROLE_END = re.compile(r"\b(manager|engineer|executive|developer|analyst|officer|assistant|supervisor|specialist|consultant|associate|lead|head|"
                       r"director|coordinator|chef|waiter|waitress|nurse|teacher|driver|technician|accountant|intern|owner|designer|architect|administrator)s?$", re.I)
_LIST_HEAD = re.compile(r"^\W*(?:(?:key|required|technical|core|desired|preferred|must[- ]have|professional|hard|job|top|main|relevant)\s+)*"
                        r"(?:key ?skills?|key ?words?|skills?(?:\s+(?:required|needed|and expertise|& expertise|set))?|competenc(?:y|ies)|tools(?: and technologies)?|technologies)\s*(?::|-|–|$)\s*(.*)$", re.I)
_ANY_HEAD = re.compile(r"^\W*(?:about|job|key|role|the|our|your|minimum|basic)?\s*(?:responsibilit|requirement|qualification|education|experience|benefit|"
                       r"description|location|salary|industry|department|employment type|role category|role\b|company|overview|duties|how to apply|"
                       r"what (?:you|we)|who you|perks|about|similar|report this|you (?:will|have|are|bring)|you.ll|in this role|day[- ]to[- ]day|must[- ]have|nice to have|duties|preferred|position|opportunity|minimum)", re.I)
_ASKS = re.compile(r"(?:experience (?:in|with|of|using)|experienced (?:in|with)|knowledge (?:of|in)|proficien(?:t|cy) (?:in|with)|skilled (?:in|at|with)|expertise (?:in|with)|"
                   r"familiar(?:ity)? with|understanding of|background in|trained in|certified in|certification in|competen(?:t|cy) (?:in|with)|ability to (?:operate|use))\s+([^.;:\n()]{3,120})", re.I)
_EMPTY = set("a an and any are as at be both by can for from good great have in including into is it its like more must new of on one or other our related relevant "
             "same similar such that the their them these this those to using various we well with within work working world you your years year environment "
             "role roles position job company team teams field area areas industry sector business similar plus preferred required desirable basic advanced "
             "strong excellent deep solid proven least minimum etc all high fast paced level senior junior people person candidate skills skill experience "
             "tools software systems system techniques methods principles practices procedures standards processes process equipment".split())


_DOING = re.compile(r"^(?:build|runn|operat|work|lead|manag|coordinat|support|provid|mak|creat|develop|design|deliver|us|driv|own|help|ensur|partner|collaborat|written|higher|complex|resilient)\w*\b", re.I)


def _wording(w):
    if w.startswith("re:"):
        return w[3:]
    body = r"[\s\-]*".join(re.escape(x) for x in re.split(r"[\s\-]+", w) if x)
    plural = "" if re.search(r"(s|[^a-z])$", w) or len(w) < 4 else "s?"
    return r"(?<![a-z0-9])" + body + plural + r"(?![a-z0-9+#])"


_FIRST = {}


def _load():
    out = []
    for line in KNOWN.splitlines():
        line = line.strip()
        if not line or line.startswith("# "):
            continue
        # " | " splits the wordings; a pattern keeps its own bars, which have no spaces round them
        ways = [w.strip() for w in line.split(" | ") if w.strip()]
        name = ways[0]
        both = [w for w in ways if not re.match(r"(ad|cv):", w)]
        ad = _AD_ONLY_STRICT.get(name) or "|".join(_wording(w) for w in both + [w[3:] for w in ways if w.startswith("ad:")])
        cv = "|".join(_wording(w) for w in both + [w[3:] for w in ways if w.startswith("cv:")])
        if name in _STRICT:
            ad = cv = _STRICT[name]
        out.append((name, re.compile(ad), re.compile(cv)))
        # the first word of every wording: a skill whose first words are nowhere in the text is not searched for (most
        # of them, for any one ad), which makes reading an ad ten times faster. Patterns are always searched
        if name not in _STRICT and name not in _AD_ONLY_STRICT and not any("re:" in w for w in ways):
            _FIRST[name] = tuple({re.split(r"[\s\-]+", re.sub(r"^(?:ad|cv):", "", w))[0] for w in ways})
    return out


SKILLS = _load()
_BY_NAME = {n: cv for n, _, cv in SKILLS}


def _known(phrase):
    """The known skill a phrase is another wording of, or ''."""
    p = phrase.lower().strip()
    for n, ad, cv in SKILLS:
        if n == p or cv.fullmatch(p):
            return n
    return ""


# boards run a keyword list together ("Restaurant SupervisorCatering ManagerInventory Control"): split where one word ends
# and the next begins, but never inside a name that is written that way
_JOINED_NAMES = re.compile(r"JavaScript|TypeScript|PostgreSQL|MySQL|NoSQL|MongoDB|GitHub|GitLab|PowerPoint|SolidWorks|AutoCAD|NodeJS|NodeJs|DevOps|PowerBI|HubSpot|"
                           r"QuickBooks|LinkedIn|GraphQL|BigQuery|WordPress|YouTube|SketchUp|SuccessFactors|ServiceNow|PyTorch|TensorFlow|InDesign|SaaS|PhonePe|MobiKwik")


def _unjoin(line):
    keep = {}
    def hold(m):
        k = "\x01%d\x02" % len(keep)
        keep[k] = m.group(0)
        return k
    t = _JOINED_NAMES.sub(hold, line)
    t = re.sub(r"(?<=[a-z\x02])(?=[A-Z\x01])|(?<=[A-Z]{2})(?=[A-Z][a-z]{2})", ", ", t)
    for k, v in keep.items():
        t = t.replace(k, v)
    return t


def _unjoin_lists(text):
    out, near = [], 0
    for ln in text.splitlines():
        m = _LIST_HEAD.match(ln.strip())
        near = 6 if m else max(0, near - 1)
        out.append(_unjoin(ln) if near and len(ln) < 400 else ln)
    return "\n".join(out)


def _clean(item):
    x = re.sub(r"\s+", " ", re.sub(r"^(?:\d+[.)]\s*)?[\W_]*|[\s.,:;\-–*•]+$", "", str(item or ""))).strip().lower()
    return x


_BUTTON = re.compile(r"(?:easy |quick )?apply\b|save\b|share\b|follow\w*\b|read more|show more|view all|report\b|sign in|log ?in|skills highlighted", re.I)


def _usable(x, words=3):
    ws = x.split()
    if not (2 <= len(x) <= 32 and 1 <= len(ws) <= words):
        return False
    if _BUTTON.match(x) or _SOFT.match(x) or _ROLE_END.search(x) or re.search(r"\d+\s*\+?\s*(?:years?|yrs?)|https?:|@|\.{2,}|…|[!?]", x):
        return False
    if ws[0] in _EMPTY and ws[0] not in ("advanced", "senior") or ws[-1] in _EMPTY - {"systems", "software", "equipment", "techniques", "procedures", "standards"}:
        return False
    return any(w not in _EMPTY and len(w) > 1 for w in ws)


def _asking(text):
    """The ad without its benefits, its company blurb and its small print. An ad whose headings we misread (nearly all of
    it would go) keeps every line and loses only the small print."""
    kept = _without_blurb(text, True)
    return kept if len(kept) >= 0.2 * len(str(text or "")) else _without_blurb(text, False)


def _without_blurb(text, sections):
    out, skip = [], ""
    for ln in str(text or "").splitlines():
        s = ln.strip()
        short = 0 < len(s) <= 60 and not s.endswith(".")
        if sections and short and (_NOT_ASKING.match(s) or _COMPANY.match(s)):
            skip = "company" if _COMPANY.match(s) else "benefits"
            continue
        # a blurb is long paragraphs, so any short line ends it; benefits are short lines, so only a heading does
        if skip and short and (skip == "company" or _ANY_HEAD.match(s) or _LIST_HEAD.match(s)):
            skip = ""
        if not skip:
            out.append(" ".join(x for x in re.split(r"(?<=[.!?])\s+", ln) if not _SMALL_PRINT.search(x)))
    return "\n".join(out)


def _own_list(text):
    """The items under the ad's own skills heading, as the ad writes them."""
    out, lines, i = [], str(text or "").splitlines(), 0
    while i < len(lines):
        m = _LIST_HEAD.match(lines[i].strip())
        i += 1
        if not m or len(lines[i - 1].strip()) > 400:
            continue
        got = [m.group(1)] if m.group(1).strip() else []
        if not got:
            while i < len(lines) and len(got) < 25:
                s = lines[i].strip()
                if not s:
                    if got:
                        break
                    i += 1
                    continue
                if _ANY_HEAD.match(s) or _LIST_HEAD.match(s) or len(s) > 160:
                    break
                got.append(s)
                i += 1
        for g in got:
            if re.search(r"[.!?]$", g.strip()) and len(g.split()) > 6:
                continue        # a sentence is not a list
            for x in re.split(r"[,;|•·]|(?<=\w{4})/(?=\w{4})|\s{2,}|\band\b", g):
                x = _clean(x)
                if _usable(x):
                    out.append(x)
    return out


def terms(ad):
    """The skills the ad names, in the order it names them."""
    return list(_terms(str(ad or "")))


@functools.lru_cache(maxsize=512)
def _terms(ad):
    text = _unjoin_lists(_asking(re.sub(r"https?://\S+|www\.\S+", " ", ad)))      # a link's words ("myworkdayjobs") are not asked for
    low = text.lower()
    found = []
    for name, rx, _ in SKILLS:
        keys = _FIRST.get(name)
        m = rx.search(low) if keys is None or any(k in low for k in keys) else None
        if m:
            found.append((m.start(), name))
    names = {n for _, n in found}

    def add(x, at):
        k = _known(x)
        # a wording already counted under its known name, or a longer/shorter way of saying one, is not a second skill
        if k or x in names or any(rx.search(x) for n, rx, _ in SKILLS if n in names):
            if k and k not in names and k not in _AD_ONLY_STRICT:       # its own strict reading already said no
                names.add(k)
                found.append((at, k))
            return
        names.add(x)
        found.append((at, x))

    for x in _own_list(text)[:12]:
        add(x, max(0, low.find(x)))
    if len(names) < MIN_TERMS:
        for m in _ASKS.finditer(text):
            for x in re.split(r",|/|&|\band\b|\bor\b", m.group(1)):
                x = _clean(re.sub(r"^\s*(?:the|a|an|using|with|in|of|various|different|modern|basic|advanced)\s+", "", x, flags=re.I))
                # a single everyday word ("travel", "building") says nothing; a single name (Rust, Nastran) does
                if _usable(x) and not _DOING.match(x) and (" " in x or re.search(r"(?<!^)\b" + re.escape(x[:1].upper() + x[1:]) + r"\b", m.group(1))):
                    add(x, m.start())
            if len(names) >= 8:
                break
    seen, out = set(), []
    for _, n in sorted(found, key=lambda t: t[0]):
        if n not in seen:
            seen.add(n)
            out.append(n)
    return out[:30]


def shows(term, resume_low):
    """True when the resume shows the skill in any of its wordings."""
    rx = _BY_NAME.get(term)
    return bool((rx or re.compile(_wording(str(term).lower()))).search(resume_low))


def match(ad, resume, extra=None):
    t = terms(ad)
    low = (str(resume or "") + "\n" + "\n".join(str(x) for x in (extra or []))).lower()
    hit = [x for x in t if shows(x, low)]
    return {"terms": t, "matched": hit, "missing": [x for x in t if x not in hit],
            "pct": round(100 * len(hit) / len(t)) if len(t) >= MIN_TERMS else None,
            "basis": "rules only: the skills this job ad names, looked for in the resume text, no AI"}
