@url:http://127.0.0.1:4791/numbers.html
Feature: Numbers must agree

  Scenario: Near twins
    When I click the "Page 3" link
    Then I should see "opened page 3"
    When I click the "Page 23" link
    Then I should see "opened page 23"
    When I click "Watch in 4K"
    Then I should see "picked 4K"
