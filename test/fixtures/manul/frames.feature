@url:http://127.0.0.1:4791/frames.html
Feature: Same-origin frames are entered

  Scenario: The host page, a form in an iframe, and a nested iframe below the fold
    When I click "Host button"
    Then I should see "host clicked"
    When I enter "ada@example.com" as the email
    And I check "Subscribe to news"
    And I select "Pro" as the plan
    Then the email should be "ada@example.com"
    And "Subscribe to news" should be checked
    When I click "Save form"
    Then I should see "Saved ada@example.com news=true plan=Pro"
    When I click "Deep button"
    Then I should see "inner clicked"
    When I hover over "Deep button"
    Then "Deep button" should be visible
