# Rare-disease discovery pass 2026-12-19 (issue #215)

*Literature-mined research hypothesis, not clinical proof or medical advice.* Every item below is a hypothesis for human review.

Method: export rebuilt with `tools/rare_disease/export.py` (470 leads, 198 papers); `pipeline.py graph-ids` run; standard-care overlaps (corticosteroids, CHOP components, ordinary antibiotics, azathioprine) excluded; each cited lead's raw PMC text was downloaded, its SHA-256 compared with `paper_sha256`, and the quote searched after normalising spaces. All `status` values are `review` (none human-promoted). Counts are PubMed E-utilities and ClinicalTrials.gov v2 on 2026-12-19 via helpers in `tools/rare_disease/novelty.py`; they are phrase-dependent.

Independence: `same_operator: true` leads are listed but count as one reading with their paper's other leads, and never as independent support.

## 1. Sirolimus (mTOR/PI3K pathway)
*Literature-mined research hypothesis, not clinical proof or medical advice.*

- **Diseases:** ALPS-FAS; PIK3CA-mutant kaposiform hemangioendothelioma; malignant PEComa; (TSC hemihypertrophy, same_operator, one reading)
- **Mechanism / target:** mTOR inhibition (mTORC1) downstream of FAS-lymphoproliferation, PI3K/PIK3CA and TSC1/2 signalling

**Supporting leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC10159173 | `ccf12c813e61ff7f044b1da461893950adc5e2ff4e3ba542e1a2b5480a92c3e5` | "Treatment with sirolimus effectively improved the patient clinical manifestations with obvious reduction in the percentage of DNTs." | autoimmune lymphoproliferative syndrome (ALPS) | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC10235594 | `02aed00c95723b510e5a8cb74444a91d924d68193a2b949c351a05de00741abc` | "The patient achieved complete response after two years of sirolimus treatment (Figures 1B, 2E, F)." | kaposiform hemangioendothelioma with PIK3CA mutation | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC4525788 | `b73468af473fe1565c8587e9714bbe5b97a72308dbf142cad8405aa0363685d1` | "The tumor had shown significant avidity on PET/CT as well as an evident response to sirolimus (rapamycin, Rapamune™) that supports the utility of mTOR inhibitors as an effective treatment for malignant PEComa." | malignant PEComa | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC10919150 | `b169417e887a91fe10d95efc82985570d1b87efee2550389b5c190aa3dd2ec35` | "Clinically, pharmacological treatment with an mTOR inhibitor sirolimus successfully ameliorated cosmetic and functional problems with no intolerable adverse effects." | tuberous sclerosis complex-associated hemihypertrophy | improved | agreed_by 2; same_operator=True; same_family=False | SUPPORTED (sha ok, quote found) |

**Contradicting / side-effect leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC10919150 | `b169417e887a91fe10d95efc82985570d1b87efee2550389b5c190aa3dd2ec35` | "Adverse effects of sirolimus were minimal, being limited to mild stomatitis." | tuberous sclerosis complex-associated hemihypertrophy | side_effect | agreed_by 2; same_operator=True; same_family=False | SUPPORTED (sha ok, quote found) |

**Novelty counts**

| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| sirolimus | autoimmune lymphoproliferative syndrome | 44 | 18 | 3 | NCT06065852, NCT02579967 |
| sirolimus | kaposiform hemangioendothelioma | 131 | 33 | 12 | NCT05351216, NCT07656909 |
| sirolimus | perivascular epithelioid cell tumor | 29 | 1 | 26 | none |
| sirolimus | tuberous sclerosis | 328 | 40 | 40 | NCT04987463 |

## 2. Tofacitinib (JAK inhibition)
*Literature-mined research hypothesis, not clinical proof or medical advice.*

- **Diseases:** SAPHO syndrome (with ulcerative colitis; with ankylosing spondylitis); Darier's disease
- **Mechanism / target:** JAK/STAT signalling in autoinflammatory and keratinocyte-adhesion disease (speculative for Darier)

**Supporting leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC11025703 | `30d8ae837c6f653d16eab3d8d89d63e72900ca809d5a1791f153e946b45bcfa7` | "The patient is currently headache-free and in sustained endoscopic remission from UC for 16 months (Figure 2)." | SAPHO syndrome with ulcerative colitis | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC12659601 | `d96e1780652521d232fbb8b6de7980a68d3f2daa43e3c20275310a083416ddf1` | "After 2 weeks, the dose was increased to 15 mg/day, resulting in approximately 90% resolution of lesions and symptoms within 1 month (Fig." | Darier’s disease | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC9174507 | `8748f7198b1b3d94833d744625f30f185fb239cc2524f38736e3d5cef33037fd` | "Tofacitinib significantly improved the patient’s skin symptoms while preventing worsening of chest and back pain when adalimumab was discontinued." | SAPHO syndrome with ankylosing spondylitis | improved | agreed_by 3; same_operator=True; same_family=False | SUPPORTED (sha ok, quote found) |

**Contradicting / side-effect leads**

None in the export for this drug.

**Novelty counts**

| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| tofacitinib | SAPHO syndrome | 27 | 9 | 0 | none |
| tofacitinib | Darier disease | 1 | 1 | 0 | none |

## 3. PD-1 blockade (pembrolizumab, nivolumab) in rare tumors
*Literature-mined research hypothesis, not clinical proof or medical advice.*

- **Diseases:** dMMR pancreatic adenocarcinoma; MSI-H intrahepatic cholangiocarcinoma; epithelioid trophoblastic tumor; esophageal and pulmonary melanoma; pituitary carcinoma
- **Mechanism / target:** PD-1/PD-L1 checkpoint release, hypermutator/MSI-H phenotype

**Supporting leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC8144075 | `254677e074c6c2d91f751b5f9ad718feeb006de80a50d28bf9810b7507eb0147` | "Herein, we describe a patient who presented with unresectable dMMR locally advanced PDAC and underwent neoadjuvant immunotherapy with pembrolizumab that resulted in a remarkable reduction of the tumor size, rendering the tumor resectable." | mismatch-repair-deficient pancreatic ductal adenocarcinoma | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC7578609 | `a1928138148136210295922da7979856c206ae80b56b443fd6e74b64f6619dfa` | "Treatment with the immune checkpoint inhibitor (ICI) pembrolizumab was commenced, which resulted in a partial response and resolution of the PVTT." | microsatellite instability-high intrahepatic cholangiocarcinoma with portal vein tumor thrombosis | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC10562736 | `dcd81563370f72f358fada9de53d508f93f5bf3c9344688ff917e9e656909704` | "Since this time, the patient has been in complete remission with hCG serum check-ups." | epithelioid trophoblastic tumor | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC8097988 | `e67dcc88dd46f5387e4aa51206ff5cdf70c94b16eb0e352a84d0240c993779fa` | "The patient received 30 courses of nivolumab and has maintained the partial response." | primary malignant melanoma of the esophagus | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC9149516 | `9356585a2a8801e8fee32a56b519df5c5a3f5705d95cb02a4f4fdf5cb209afdc` | "In conclusion, we encountered a rare case of primary pulmonary MM, successfully treated with a combination of nivolumab and ipilimumab." | primary pulmonary malignant melanoma | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC7757504 | `b3474d8742119cd8dead4e4b1fe4ff73ef36b880d7121c4d8dd6f957de9009c7` | "Two out of four patients had a radiographic and hormonal response to CPI therapy." | pituitary carcinoma | improved | agreed_by 3; same_operator=True; same_family=False | SUPPORTED (sha ok, quote found) |

**Contradicting / side-effect leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC7757504 | `b3474d8742119cd8dead4e4b1fe4ff73ef36b880d7121c4d8dd6f957de9009c7` | "One patient with a prolactin-secreting carcinoma (patient 4) had progressive disease." | pituitary carcinoma | worse | agreed_by 3; same_operator=True; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC7757504 | `b3474d8742119cd8dead4e4b1fe4ff73ef36b880d7121c4d8dd6f957de9009c7` | "Ultimately, he enrolled in the pembrolizumab trial and completed six cycles, with a best radiographic response of stable disease for 4 months." | pituitary carcinoma | no_change | agreed_by 2; same_operator=True; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC8144075 | `254677e074c6c2d91f751b5f9ad718feeb006de80a50d28bf9810b7507eb0147` | "He developed several grade 3 immune-related adverse events (irAEs) after two doses of pembrolizumab, including psoriatic skin rash, arthralgia, and fatigue." | mismatch-repair-deficient pancreatic ductal adenocarcinoma | side_effect | agreed_by 2; same_operator=True; same_family=False | SUPPORTED (sha ok, quote found) |

**Novelty counts**

| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| pembrolizumab | epithelioid trophoblastic tumor | 8 | 1 | 0 | none |
| pembrolizumab | pituitary carcinoma | 7 | 4 | 0 | none |
| pembrolizumab | cholangiocarcinoma microsatellite instability | 0 | 0 | 1 | NCT02628067 |
| pembrolizumab | pancreatic mismatch repair deficient | 0 | 0 | 3 | NCT05086692, NCT05093231 |
| nivolumab | esophageal melanoma | 5 | 1 | 16 | NCT04044859, NCT05384496, NCT04114136, NCT07518043, NCT07223424, NCT02465060, NCT05111574, NCT05267626 |

## 4. Eculizumab (C5 complement)
*Literature-mined research hypothesis, not clinical proof or medical advice.*

- **Diseases:** atypical HUS (3 papers); contradicted in acquired TTP
- **Mechanism / target:** terminal complement C5 inhibition in complement-mediated thrombotic microangiopathy

**Supporting leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC5237177 | `37e508f7392596501aeab1e827701a49b7dd6cc5bb1322e50f0c2b65c8cff93a` | "The patient responded well (resolution of thrombotic microangiopathy and recovery of renal function) to eculizumab, with continued remission after discharge" | atypical hemolytic uremic syndrome in pregnancy | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC10158988 | `662d0623b38833d66c0c19dc70a2ff3531eb60fc3259b2be1d461e495a0309e9` | "At the outpatient follow-up visit, she had received 4 doses of eculizumab and her hemoglobin and platelets had stabilized." | atypical hemolytic uremic syndrome | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC4170201 | `7eacfee5b7c393d6e79e176fe5910faf08c6bc542faf530e5ee2800fb1377bb9` | "During long-term eculizumab treatment, thrombotic microangiopathy manifestations were inhibited and renal and cardiac function restored, with no need for other invasive treatments." | atypical hemolytic uremic syndrome (postpartum thrombotic microangiopathy) | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

**Contradicting / side-effect leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC7649819 | `b8f61ff6e1515c3c11b40f70fb2477b170c0bad4080ca00457633d2ff1445b20` | "we decided to administer eculizumab to our patient as a rescue therapy on day 11. Despite complement blockade, we did not observe any improvement of TMA activity and neurological involvement." | acquired thrombotic thrombocytopenic purpura | no_change | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

**Novelty counts**

| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| eculizumab | atypical hemolytic uremic syndrome | 1009 | 263 | 21 | NCT05726916 |
| eculizumab | thrombotic thrombocytopenic purpura | 156 | 56 | 0 | none |

## 5. Tocilizumab (IL-6R)
*Literature-mined research hypothesis, not clinical proof or medical advice.*

- **Diseases:** Cogan-associated large-vessel vasculitis; membranous nephropathy with multicentric Castleman disease; giant cell arteritis with chronic bronchitis
- **Mechanism / target:** IL-6 receptor blockade in IL-6-driven inflammation

**Supporting leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC10713379 | `931cdb74e13f54c98ec3b232c9a47181ddc59bb35e0bd1ab85b8109480d9774c` | "He was treated with high-dose prednisolone and subcutaneous tocilizumab (162 mg/week), resulting in successful improvements in his ocular and vascular involvements." | large-vessel vasculitis associated with atypical Cogan's syndrome | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC8191014 | `67adbc25306de45031b0c997eef72dfdeea5039869736a96ffbc0f3248e8d852` | "After treatment with tocilizumab, the patient’s C-reactive protein (CRP) elevation, anemia, and polyclonal gammopathy improved (Fig." | membranous nephropathy associated with multicentric Castleman’s disease | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC10329511 | `7a9b0380cccf97e6dcdb0704d506533068957c04aac365a327b637aa3b0fae11` | "Within one year of treatment with tocilizumab, the patient’s dry cough disappeared, and a chest CT scan showed no infiltration surrounding the bronchi in the lungs." | giant cell arteritis with chronic bronchitis | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

**Contradicting / side-effect leads**

None in the export for this drug.

**Novelty counts**

| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| tocilizumab | Cogan syndrome | 12 | 2 | 1 | none |
| tocilizumab | multicentric Castleman disease membranous nephropathy | 0 | 0 | 0 | none |
| tocilizumab | giant cell arteritis | 551 | 95 | 27 | NCT06037460, NCT07138898 |

## 6. Bevacizumab (VEGF-A)
*Literature-mined research hypothesis, not clinical proof or medical advice.*

- **Diseases:** testicular serous adenocarcinoma; anal canal neuroendocrine adenocarcinoma; intracranial Ewing's sarcoma; pulmonary tumor thrombotic microangiopathy
- **Mechanism / target:** VEGF-A inhibition (all in combination chemotherapy except PTTM)

**Supporting leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC11968363 | `a8bd6796190754b1cc81cc157e42edb48618cb42108d5487e12bcbd4dcf61723` | "A partial response (PR) was achieved, with a reduction in serum CA-125 levels to 26.5 U/mL after chemotherapy combined with targeted therapy" | ovarian-type serous adenocarcinoma of the testis | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC6245632 | `90c6ff8b3910d34327f6661ec520c7496928d948b75f813b3e6c19d2977eee5f` | "a good partial response with normal serum tumor markers has been maintained for more than 11 months after the initial treatment" | anal canal adenocarcinoma with neuroendocrine features accompanying secondary extramammary Paget disease | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC3398078 | `0fbc5c7beaa1d85584006b2e775b0f073acc5c78fb26a16ed107eaf10d94b0fc` | "this combination of vorinostat with oral etoposide and bevacizumab did provide some control of his leptomeningeal disease." | intracranial Ewing's sarcoma | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC10681781 | `c016c862281642eb18e3d8282b42d0e1b6da205f8685c18390098adb27d28c08` | "Herein, we report a case in which PTTM secondary to breast cancer showed a good prognosis after treatment with bevacizumab." | pulmonary tumor thrombotic microangiopathy secondary to breast cancer | improved | agreed_by 2; same_operator=True; same_family=False | SUPPORTED (sha ok, quote found) |

**Contradicting / side-effect leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC9675378 | `0290c2d2e8f22dabb791e97b24ae0fc4c22ce34499565d73084385298bc2a3c3` | "Seven courses of atezolizumab/bevacizumab were administered for hepatocellular carcinoma, but idiopathic abdominal pain and diarrhea (grade 2) developed. On the third day after admission, jejunal perforation was observed, and emergency surgery was performed." | hepatocellular carcinoma | side_effect | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

**Novelty counts**

| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| bevacizumab | testicular serous | 0 | 0 | 0 | none |
| bevacizumab | anal canal neuroendocrine | 0 | 0 | 0 | none |
| bevacizumab | Ewing sarcoma | 11 | 3 | 5 | NCT07897968, NCT03715933 |

## 7. Cyclosporine (calcineurin)
*Literature-mined research hypothesis, not clinical proof or medical advice.*

- **Diseases:** eosinophilic fasciitis; FSGS with aplastic anemia
- **Mechanism / target:** calcineurin/T-cell inhibition; both given with prednisone (confounded)

**Supporting leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC2995928 | `a00c479e959c8486902829e91738541301553c4099b0fdfe5d0ea67df66d6b62` | "The patient was successfully treated with systemic corticotherapy and Cyclosporine" | eosinophilic fasciitis (Schulman syndrome) | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC2816307 | `5f5cea86e878dce9587e68b3fda1f66a149289526e2eab112aacf2df0592abf5` | "She was treated with immunosuppressive therapy of prednisone 60 mg/day orally for 8 weeks and cyclosporine A 15 mg/kg/day orally." | focal segmental glomerulosclerosis associated with aplastic anemia | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

**Contradicting / side-effect leads**

None in the export for this drug.

**Novelty counts**

| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| cyclosporine | focal segmental glomerulosclerosis | 318 | 116 | 2 | none |

## 8. Thiamine
*Literature-mined research hypothesis, not clinical proof or medical advice.*

- **Diseases:** thiamine-responsive megaloblastic anemia; 5-FU encephalopathy/thiamine deficiency
- **Mechanism / target:** thiamine transport/cofactor repletion (different mechanisms)

**Supporting leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC3065315 | `cd30dced0a31009dda067c385e2e7fe7c05f28ea638f8822ec0472ec027fb38d` | "Hyperglycemia resolved three days later" | thiamine-responsive megaloblastic anaemia syndrome (hyperglycemia) | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC3177792 | `f3add8e97c3b2268196556d8ffca76b8ab970463edf7888510685fc26c6ebd0d` | "The patient showed signs of improvement within hours after this multimodal approach and recovered within several days." | severe encephalopathy, lactic acidosis, vegetative instability and neuropathy (5-FU toxicity/thiamine deficiency) | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

**Contradicting / side-effect leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC3065315 | `cd30dced0a31009dda067c385e2e7fe7c05f28ea638f8822ec0472ec027fb38d` | "early diagnosis and treatment with oral thiamine (100 mg/day) could not prevent deafness in TRMA syndrome" | thiamine-responsive megaloblastic anaemia syndrome (deafness) | no_change | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

**Novelty counts**

| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| thiamine | thiamine-responsive megaloblastic anemia | 128 | 7 | 0 | none |

## 9. Dapsone
*Literature-mined research hypothesis, not clinical proof or medical advice.*

- **Diseases:** pemphigus herpetiformis; isolated solar angioedema
- **Mechanism / target:** neutrophil/eosinophil-mediated skin inflammation (speculative)

**Supporting leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC3263577 | `cd90e7beff05adb6ed8f79c2feadec54ad5fa4d4dd403930d87bb47288b8e485` | "Diagnosis of PH was made, and treatment with Dapsone 2 mg/kg per day resulted in total clinical remission." | pemphigus herpetiformis | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC13222562 | `6f5977e6b137677b3ed57dce397552b90bfcd88e4a72d8a4feecd230c11e7d54` | "After three months of dapsone therapy, flares decreased in frequency and severity, and sun tolerance improved." | isolated solar angioedema | improved | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

**Contradicting / side-effect leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC6362419 | `988b69b6fc17170173fba202bbb6ad1c89ac4ec05d95a8bd05a0833f51f59079` | "Despite combined systemic treatment with prednisolone and either dapsone or azathioprine, a progress of the disease occurred leading to severe ocular and laryngeal complications." | mucous membrane pemphigoid | worse | agreed_by 2; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

**Novelty counts**

| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| dapsone | pemphigus herpetiformis | 22 | 2 | 0 | none |
| dapsone | solar angioedema | 1 | 1 | 0 | none |

## 10. Spironolactone
*Literature-mined research hypothesis, not clinical proof or medical advice.*

- **Diseases:** familial hypokalemic periodic paralysis (CACNA1S); estrogen dermatitis
- **Mechanism / target:** mineralocorticoid/androgen receptor antagonism; no shared mechanism (weakest)

**Supporting leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC2808567 | `d2ce15e92f26abad8b071680f086dc13ee0ebf8c8f652110cd9fb913bb82a430` | "The patient was treated with spironolactone (25 mg b.i.d.), and he showed a dramatic improvement in his symptoms within 2 days." | familial hypokalemic periodic paralysis (CACNA1S R1239G) | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |
| PMC12872275 | `c17d4480a2026da6e568cacbeb4239bb9c06558ceee15173408a6a421c078f39` | "The rash completely resolved on the lower dose within a few months." | estrogen dermatitis | improved | agreed_by 3; same_operator=False; same_family=False | SUPPORTED (sha ok, quote found) |

**Contradicting / side-effect leads**

| PMCID | raw SHA-256 | verbatim quote | disease | outcome | agreement | verification |
|---|---|---|---|---|---|---|
| PMC12872275 | `c17d4480a2026da6e568cacbeb4239bb9c06558ceee15173408a6a421c078f39` | "She was started on spironolactone 100 mg daily, which was reduced to 50 mg after experiencing palpitations." | estrogen dermatitis | side_effect | agreed_by 2; same_operator=True; same_family=False | SUPPORTED (sha ok, quote found) |

**Novelty counts**

| drug | disease term | PubMed pairs | PubMed w/ negative wording | ClinicalTrials.gov studies | active trials |
|---|---|---|---|---|---|
| spironolactone | estrogen dermatitis | 1 | 1 | 0 | none |

