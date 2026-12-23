import { expect, test } from "bun:test";
import { shownKeyVariable } from "../src/modules/config/services/provider-loosening.ts";

test.each([
  ["OMNIROUTE_API_KEY", "OMNIROUTE_API_KEY"],
  ["GITHUB_TOKEN", "GITHUB_TOKEN"],
  ["OPENAI_API_KEY_2", "OPENAI_API_KEY_2"],
  ["OPENAI_APIKEY", "OPENAI_APIKEY"],
  ["MY_KEY_PROD", "MY_KEY_PROD"],
  ["OPENAI_API_KEY2", "OPENAI_API_KEY2"],
  ["OPENAI_API_KEYS", "OPENAI_API_KEYS"],
  ["GATEWAY_TOKEN_EU_WEST1", "GATEWAY_TOKEN_EU_WEST1"],
  ["OPENAI_API_KEY_PRODUCTION", "OPENAI_API_KEY_PRODUCTION"],
  ["OPENAI_API_KEY_DEVELOPMENT", "OPENAI_API_KEY_DEVELOPMENT"],
  ["OPENAI_API_KEY_2026", "OPENAI_API_KEY_2026"],
  ["MY_COMPANY_AI_GATEWAY_API_KEY", "MY_COMPANY_AI_GATEWAY_API_KEY"],
  ["E2B_API_KEY", "E2B_API_KEY"],
  ["awk_1f9c2b7d4ft8", "awk_…"],
  ["openai_api_key_two", "open…"],
  ["A1B2C3D4E5F60718293A4B5C6D7E8F90", "A1B2…"],
  ["QWERTY_KEY_1234567890", "QWER…"],
  ["PROD_KEY_K7QXW2MPL9", "PROD…"],
  ["MYORG_TOKEN_QWEASDZXCRTYFG", "MYOR…"],
  ["PROD_KEY_KQXWZMPLAB", "PROD…"],
  ["PROD_KEY_K7_QX2_MPL9", "PROD…"],
  ["MYORG_KEY_QWEASDZXCR_TYUIOPASDF", "MYOR…"],
  ["K7QXW2MPL9ZB_KEY", "K7QX…"],
  ["QWERTYUIOPASDFGHJKLZXC_KEY", "QWER…"],
  ["short_pasted", "name not shown"],
  ["GLM", "name not shown"],
])("the key variable %s is shown as %s", (name, shown) => {
  expect(shownKeyVariable(name)).toBe(shown);
});
