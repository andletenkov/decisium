@url:http://127.0.0.1:4791/shadow.html
Feature: Nested shadow roots are read

  Scenario: Text
    Then I should see "Outer card"
    And I should see "Deeply nested note"
    And I should not see "color:green"
